import { type BotSpec, type BotVmRecord } from "@hippo/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  BotVmDriver,
  BotVmDriverError,
  type BotVmInspectResult,
  type BotVmStartRequest,
} from "./BotVmDriver.ts";

const DEFAULT_DOCKER_PROXY_URL = "http://docker-socket-proxy:2375";
const DEFAULT_WORKER_IMAGE = "ghcr.io/generalmaupie/hippo-worker:latest";
const DEFAULT_DOCKER_NETWORK = "hippo-sandboxes";
const DEFAULT_MEMORY_MB = 2048;
const DEFAULT_IDLE_STOP_MINUTES = 15;
const DEFAULT_CPUS = 2;
const DEFAULT_WORKER_PORT = 3773;

const DockerCreateResponseSchema = Schema.Struct({
  Id: Schema.String,
  Warnings: Schema.optional(Schema.Array(Schema.String)),
});

const DockerInspectResponseSchema = Schema.Struct({
  Id: Schema.String,
  Name: Schema.optional(Schema.String),
  Config: Schema.optional(
    Schema.Struct({
      Labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
  State: Schema.optional(
    Schema.Struct({
      Status: Schema.optional(Schema.String),
      Running: Schema.optional(Schema.Boolean),
      Dead: Schema.optional(Schema.Boolean),
      ExitCode: Schema.optional(Schema.Number),
      StartedAt: Schema.optional(Schema.String),
    }),
  ),
});

const DockerContainerSummarySchema = Schema.Struct({
  Id: Schema.String,
  Names: Schema.optional(Schema.Array(Schema.String)),
  State: Schema.optional(Schema.String),
  Labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const DockerContainerListSchema = Schema.Array(DockerContainerSummarySchema);

const DockerCreateBodyJson = Schema.fromJsonString(
  Schema.Struct({
    Image: Schema.String,
    User: Schema.String,
    Labels: Schema.Record(Schema.String, Schema.String),
    Env: Schema.Array(Schema.String),
    HostConfig: Schema.Struct({
      CapDrop: Schema.Array(Schema.String),
      SecurityOpt: Schema.Array(Schema.String),
      PidsLimit: Schema.Int,
      NanoCpus: Schema.Int,
      Memory: Schema.Int,
      NetworkMode: Schema.String,
      Binds: Schema.Array(Schema.String),
      Runtime: Schema.optional(Schema.String),
    }),
  }),
);

const encodeDockerCreateBodyJson = Schema.encodeEffect(DockerCreateBodyJson);
const decodeCreateResponseJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DockerCreateResponseSchema),
);
const decodeInspectResponseJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DockerInspectResponseSchema),
);
const decodeContainerListJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DockerContainerListSchema),
);
const isBotVmDriverError = Schema.is(BotVmDriverError);

function sanitizeDockerToken(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "bot";
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) {
    return fallback;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeProxyBaseUrl(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) {
    return DEFAULT_DOCKER_PROXY_URL;
  }
  return trimmed.replace(/\/+$/, "");
}

function mapDockerStateToStatus(state?: {
  readonly Status?: string | undefined;
  readonly Running?: boolean | undefined;
  readonly Dead?: boolean | undefined;
}): BotVmRecord["status"] {
  if (state?.Running === true) {
    return "running";
  }
  if (state?.Dead === true) {
    return "error";
  }
  const status = state?.Status?.toLowerCase();
  if (status === "created" || status === "restarting") {
    return "creating";
  }
  if (status === "removing") {
    return "destroying";
  }
  if (status === "running") {
    return "running";
  }
  if (status === "dead") {
    return "error";
  }
  return "stopped";
}

function computeIdleDeadlineIso(now: DateTime.Utc, idleStopMinutes: number): string | undefined {
  if (idleStopMinutes <= 0) {
    return undefined;
  }
  const millis = DateTime.toEpochMillis(now) + idleStopMinutes * 60_000;
  return DateTime.formatIso(DateTime.makeUnsafe(millis));
}

export interface DockerContainerSpecInput {
  readonly bot: BotSpec;
  readonly vmId: string;
  readonly containerName: string;
  readonly defaultImage: string;
  readonly defaultMemoryMb: number;
  readonly networkName: string;
  readonly defaultRuntime?: string;
  readonly runKey?: string;
  readonly workspacePath?: string;
  readonly pairingToken?: string;
  readonly controlPlaneUrl?: string;
}

export function buildDockerContainerConfig(input: DockerContainerSpecInput) {
  const safeBotId = sanitizeDockerToken(input.bot.id);
  const persistent = input.bot.vm.mode === "dedicated" || input.bot.vm.mode === "shared";
  const volumeName = persistent ? `hippo-bot-${safeBotId}` : undefined;
  const cpus =
    input.bot.vm.cpus !== undefined && input.bot.vm.cpus > 0 ? input.bot.vm.cpus : DEFAULT_CPUS;
  const memoryMb =
    input.bot.vm.memoryMb !== undefined && input.bot.vm.memoryMb > 0
      ? input.bot.vm.memoryMb
      : input.defaultMemoryMb;
  const runtime = input.bot.vm.runtime?.trim() || input.defaultRuntime?.trim() || undefined;
  const networkMode = input.bot.vm.egressPolicy === "none" ? "none" : input.networkName;

  const binds: Array<string> = [];
  if (volumeName !== undefined) {
    binds.push(`${volumeName}:/workspace`);
    if (input.bot.vm.persistBrowserProfile) {
      binds.push(`${volumeName}-browser:/data/.cache/ms-playwright`);
    }
  }
  if (input.workspacePath !== undefined && input.workspacePath.trim().length > 0) {
    binds.push(`${input.workspacePath.trim()}:/workspace/repo:rw`);
  }

  const env: Array<string> = [
    `HIPPO_BOT_ID=${input.bot.id}`,
    `HIPPO_VM_ID=${input.vmId}`,
    `HIPPO_VM_MODE=${input.bot.vm.mode}`,
    `HIPPO_EGRESS_POLICY=${input.bot.vm.egressPolicy}`,
    "T3CODE_TELEMETRY_ENABLED=false",
  ];
  if (input.runKey !== undefined) {
    env.push(`HIPPO_RUN_KEY=${input.runKey}`);
  }
  if (input.controlPlaneUrl !== undefined) {
    env.push(`HIPPO_CONTROL_PLANE_URL=${input.controlPlaneUrl}`);
  }
  if (input.pairingToken !== undefined) {
    env.push(`HIPPO_PAIRING_TOKEN=${input.pairingToken}`);
  }

  const labels: Record<string, string> = {
    "hippo.managed": "true",
    "hippo.bot.id": input.bot.id,
    "hippo.vm.id": input.vmId,
    "hippo.vm.mode": input.bot.vm.mode,
  };
  if (input.runKey !== undefined) {
    labels["hippo.run.key"] = input.runKey;
  }

  return {
    volumeName,
    payload: {
      Image: input.bot.vm.image?.trim() || input.defaultImage,
      User: "1000:1000",
      Labels: labels,
      Env: env,
      HostConfig: {
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges:true"],
        PidsLimit: 512,
        NanoCpus: Math.max(100_000_000, Math.round(cpus * 1_000_000_000)),
        Memory: Math.max(128, Math.round(memoryMb)) * 1024 * 1024,
        NetworkMode: networkMode,
        Binds: binds,
        ...(runtime !== undefined ? { Runtime: runtime } : {}),
      },
    },
  };
}

export const DockerBotVmDriver = {
  layer: Layer.effect(
    BotVmDriver,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient;
      const env = yield* HostProcess.Environment;
      const random = yield* SecureRandom.SecureRandom;

      const baseUrl = normalizeProxyBaseUrl(env["HIPPO_DOCKER_PROXY_URL"]);
      const defaultImage = env["HIPPO_WORKER_IMAGE"]?.trim() || DEFAULT_WORKER_IMAGE;
      const defaultRuntime = env["HIPPO_VM_DOCKER_RUNTIME"]?.trim() || undefined;
      const networkName = env["HIPPO_VM_DOCKER_NETWORK"]?.trim() || DEFAULT_DOCKER_NETWORK;
      const defaultMemoryMb = parsePositiveInt(env["HIPPO_BOT_VM_MEMORY_MB"], DEFAULT_MEMORY_MB);
      const defaultIdleStopMin = parsePositiveInt(
        env["HIPPO_BOT_VM_IDLE_STOP_MIN"],
        DEFAULT_IDLE_STOP_MINUTES,
      );
      const workerPort = parsePositiveInt(env["HIPPO_WORKER_PORT"], DEFAULT_WORKER_PORT);

      const wrapError =
        (operation: string, message: string, status?: number) =>
        (cause: unknown): BotVmDriverError =>
          isBotVmDriverError(cause)
            ? cause
            : new BotVmDriverError({
                operation,
                message,
                ...(status !== undefined ? { status } : {}),
                cause,
              });

      const executeRequest = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
        httpClient
          .execute(request)
          .pipe(
            Effect.mapError(
              wrapError(operation, `Docker proxy request failed during ${operation}.`),
            ),
          );

      const readText = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
        response.text.pipe(
          Effect.mapError(
            wrapError(
              operation,
              `Failed to read Docker response during ${operation}.`,
              response.status,
            ),
          ),
        );

      const ensureOk = (operation: string, response: HttpClientResponse.HttpClientResponse) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response)
          : readText(operation, response).pipe(
              Effect.flatMap((body) =>
                Effect.fail(
                  new BotVmDriverError({
                    operation,
                    status: response.status,
                    message: `Docker Engine API returned HTTP ${response.status} during ${operation}${body ? `: ${body.slice(0, 200)}` : "."}`,
                  }),
                ),
              ),
            );

      const isAvailable = Effect.fn("DockerBotVmDriver.isAvailable")(function* () {
        const res = yield* executeRequest(
          "isAvailable",
          HttpClientRequest.get(`${baseUrl}/_ping`),
        ).pipe(
          Effect.flatMap((response) => ensureOk("isAvailable", response)),
          Effect.option,
        );
        return Option.isSome(res);
      });

      const startVm = Effect.fn("DockerBotVmDriver.startVm")(function* (
        request: BotVmStartRequest,
      ) {
        const shortId = (yield* random.uuidV4()).slice(0, 8);
        const safeBotId = sanitizeDockerToken(request.bot.id);
        const vmId = `vm-${safeBotId}-${shortId}`;
        const containerName = `hippo-${vmId}`;

        const spec = buildDockerContainerConfig({
          bot: request.bot,
          vmId,
          containerName,
          defaultImage,
          defaultMemoryMb,
          networkName,
          ...(defaultRuntime !== undefined ? { defaultRuntime } : {}),
          ...(request.runKey !== undefined ? { runKey: request.runKey } : {}),
          ...(request.workspacePath !== undefined ? { workspacePath: request.workspacePath } : {}),
          ...(request.pairingToken !== undefined ? { pairingToken: request.pairingToken } : {}),
          ...(request.controlPlaneUrl !== undefined
            ? { controlPlaneUrl: request.controlPlaneUrl }
            : {}),
        });

        const bodyText = yield* encodeDockerCreateBodyJson(spec.payload).pipe(
          Effect.mapError(
            wrapError("startVm", "Failed to encode Docker create container payload."),
          ),
        );

        const createUrl = `${baseUrl}/containers/create?name=${encodeURIComponent(containerName)}`;
        const createResponse = yield* executeRequest(
          "createContainer",
          HttpClientRequest.post(createUrl).pipe(
            HttpClientRequest.bodyText(bodyText, "application/json"),
          ),
        ).pipe(Effect.flatMap((res) => ensureOk("createContainer", res)));

        const createBody = yield* readText("createContainer", createResponse);
        const created = yield* decodeCreateResponseJson(createBody).pipe(
          Effect.mapError(wrapError("createContainer", "Invalid Docker create container JSON.")),
        );

        yield* executeRequest(
          "startContainer",
          HttpClientRequest.post(`${baseUrl}/containers/${encodeURIComponent(created.Id)}/start`),
        ).pipe(Effect.flatMap((res) => ensureOk("startContainer", res)));

        const now = yield* DateTime.now;
        const lastActivityAt = DateTime.formatIso(now);
        const idleMinutes = request.bot.vm.idleStopMinutes ?? defaultIdleStopMin;
        const idleDeadlineAt = computeIdleDeadlineIso(now, idleMinutes);
        const endpointUrl =
          request.bot.vm.egressPolicy === "none"
            ? undefined
            : `http://${containerName}:${workerPort}`;

        return {
          vmId,
          botId: request.bot.id,
          mode: request.bot.vm.mode,
          driver: "docker",
          status: "running",
          containerId: created.Id,
          ...(spec.volumeName !== undefined ? { volumeName: spec.volumeName } : {}),
          ...(endpointUrl !== undefined ? { endpointUrl } : {}),
          lastActivityAt,
          ...(idleDeadlineAt !== undefined ? { idleDeadlineAt } : {}),
          ...(request.runKey !== undefined ? { runKey: request.runKey } : {}),
        } satisfies BotVmRecord;
      });

      const stopVm = Effect.fn("DockerBotVmDriver.stopVm")(function* (containerId: string) {
        const res = yield* executeRequest(
          "stopVm",
          HttpClientRequest.post(
            `${baseUrl}/containers/${encodeURIComponent(containerId)}/stop?t=10`,
          ),
        );
        // 204 stopped cleanly, 304 already stopped, 404 container gone.
        if (res.status === 204 || res.status === 304 || res.status === 404 || res.status === 200) {
          return;
        }
        yield* ensureOk("stopVm", res);
      });

      const removeVm = Effect.fn("DockerBotVmDriver.removeVm")(function* (
        containerId: string,
        options?: { readonly force?: boolean },
      ) {
        const force = options?.force === true ? "true" : "false";
        const res = yield* executeRequest(
          "removeVm",
          HttpClientRequest.delete(
            `${baseUrl}/containers/${encodeURIComponent(containerId)}?force=${force}`,
          ),
        );
        if (res.status === 204 || res.status === 404 || res.status === 200) {
          return;
        }
        yield* ensureOk("removeVm", res);
      });

      const inspectVm = Effect.fn("DockerBotVmDriver.inspectVm")(function* (containerId: string) {
        const res = yield* executeRequest(
          "inspectVm",
          HttpClientRequest.get(`${baseUrl}/containers/${encodeURIComponent(containerId)}/json`),
        );
        if (res.status === 404) {
          return Option.none<BotVmInspectResult>();
        }
        yield* ensureOk("inspectVm", res);
        const body = yield* readText("inspectVm", res);
        const parsed = yield* decodeInspectResponseJson(body).pipe(
          Effect.mapError(wrapError("inspectVm", "Invalid Docker container inspect response.")),
        );
        const labels = parsed.Config?.Labels;
        const rawName = parsed.Name?.replace(/^\/+/, "");
        const botId = labels?.["hippo.bot.id"];
        const vmId = labels?.["hippo.vm.id"];
        const startedAt = parsed.State?.StartedAt;
        const endpointUrl =
          rawName && rawName.length > 0 ? `http://${rawName}:${workerPort}` : undefined;
        return Option.some<BotVmInspectResult>({
          containerId: parsed.Id,
          status: mapDockerStateToStatus(parsed.State),
          ...(botId !== undefined ? { botId } : {}),
          ...(vmId !== undefined ? { vmId } : {}),
          ...(endpointUrl !== undefined ? { endpointUrl } : {}),
          ...(startedAt !== undefined ? { startedAt } : {}),
        });
      });

      const listManagedVms = Effect.fn("DockerBotVmDriver.listManagedVms")(function* () {
        const filters = encodeURIComponent('{"label":["hippo.managed=true"]}');
        const res = yield* executeRequest(
          "listManagedVms",
          HttpClientRequest.get(`${baseUrl}/containers/json?all=true&filters=${filters}`),
        ).pipe(Effect.flatMap((response) => ensureOk("listManagedVms", response)));
        const body = yield* readText("listManagedVms", res);
        const entries = yield* decodeContainerListJson(body).pipe(
          Effect.mapError(wrapError("listManagedVms", "Invalid Docker container list JSON.")),
        );
        return entries.map((entry) => {
          const labels = entry.Labels;
          const rawName = entry.Names?.[0]?.replace(/^\/+/, "");
          const botId = labels?.["hippo.bot.id"];
          const vmId = labels?.["hippo.vm.id"];
          const endpointUrl =
            rawName && rawName.length > 0 ? `http://${rawName}:${workerPort}` : undefined;
          return {
            containerId: entry.Id,
            status: mapDockerStateToStatus({
              Status: entry.State,
              Running: entry.State === "running",
            }),
            ...(botId !== undefined ? { botId } : {}),
            ...(vmId !== undefined ? { vmId } : {}),
            ...(endpointUrl !== undefined ? { endpointUrl } : {}),
          } satisfies BotVmInspectResult;
        });
      });

      return BotVmDriver.of({
        kind: "docker",
        isAvailable,
        startVm,
        stopVm,
        removeVm,
        inspectVm,
        listManagedVms,
      });
    }),
  ),
};
