import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type BotSpec } from "@hippo/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { ServerConfig } from "../../config.ts";
import { BotVmManager } from "./BotVmManager.ts";
import { DockerBotVmDriver } from "./DockerBotVmDriver.ts";

const DockerCreatePayloadSchema = Schema.Struct({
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
});

const decodeDockerCreatePayload = Schema.decodeUnknownSync(
  Schema.fromJsonString(DockerCreatePayloadSchema),
);

function makeBotSpec(overrides?: Partial<BotSpec>): BotSpec {
  return {
    id: "inner-loop-builder",
    name: "Inner-Loop Builder",
    role: "Builder",
    description: "Builds changes inside a hardened bot VM.",
    enabled: true,
    systemPrompt: "Build cleanly.",
    skills: ["poteto-mode"],
    modelRouting: { default: "claude:claude-sonnet-4-5" },
    vm: {
      mode: "dedicated",
      cpus: 4,
      memoryMb: 4096,
      idleStopMinutes: 15,
      persistBrowserProfile: true,
      egressPolicy: "open",
    },
    trustLevel: "draft_verify",
    permissions: {
      canStartWorkflows: ["hippo-live-verify"],
      canProposeWorkflows: false,
      canInvokeBots: ["live-verifier"],
      canManageOwnVm: true,
      maxConcurrentRuns: 2,
      maxRetriesPerTask: 2,
    },
    guardRules: [],
    triggers: [{ type: "manual" }],
    ...overrides,
  };
}

interface FakeDockerRecorder {
  readonly createdPayloads: Array<{
    readonly containerName: string | null;
    readonly payload: typeof DockerCreatePayloadSchema.Type;
  }>;
  readonly startedIds: Array<string>;
  readonly stoppedIds: Array<string>;
  readonly removedIds: Array<string>;
}

function makeFakeDockerClient() {
  let seq = 0;
  const containers = new Map<string, { name: string; running: boolean }>();
  const recorder: FakeDockerRecorder = {
    createdPayloads: [],
    startedIds: [],
    stoppedIds: [],
    removedIds: [],
  };

  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const path = url.pathname;
      if (request.method === "GET" && path === "/_ping") {
        return HttpClientResponse.fromWeb(request, new Response("OK", { status: 200 }));
      }

      if (request.method === "POST" && path === "/containers/create") {
        seq += 1;
        const id = `cid-${seq}`;
        const containerName = url.searchParams.get("name");
        const rawBody =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        const payload = decodeDockerCreatePayload(rawBody);
        recorder.createdPayloads.push({ containerName, payload });
        containers.set(id, {
          name: containerName ?? id,
          running: false,
        });
        return HttpClientResponse.fromWeb(request, Response.json({ Id: id }, { status: 201 }));
      }

      const startMatch = path.match(/^\/containers\/([^/]+)\/start$/);
      if (request.method === "POST" && startMatch !== null) {
        const id = decodeURIComponent(startMatch[1]!);
        const entry = containers.get(id);
        if (!entry) {
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ message: "not found" }, { status: 404 }),
          );
        }
        entry.running = true;
        recorder.startedIds.push(id);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }

      const stopMatch = path.match(/^\/containers\/([^/]+)\/stop$/);
      if (request.method === "POST" && stopMatch !== null) {
        const id = decodeURIComponent(stopMatch[1]!);
        const entry = containers.get(id);
        if (entry) {
          entry.running = false;
        }
        recorder.stoppedIds.push(id);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }

      const deleteMatch = path.match(/^\/containers\/([^/]+)$/);
      if (request.method === "DELETE" && deleteMatch !== null) {
        const id = decodeURIComponent(deleteMatch[1]!);
        containers.delete(id);
        recorder.removedIds.push(id);
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
      }

      const inspectMatch = path.match(/^\/containers\/([^/]+)\/json$/);
      if (request.method === "GET" && inspectMatch !== null) {
        const id = decodeURIComponent(inspectMatch[1]!);
        const entry = containers.get(id);
        if (!entry) {
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ message: "not found" }, { status: 404 }),
          );
        }
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            Id: id,
            Name: `/${entry.name}`,
            Config: { Labels: { "hippo.managed": "true" } },
            State: { Running: entry.running, Status: entry.running ? "running" : "exited" },
          }),
        );
      }

      if (request.method === "GET" && path === "/containers/json") {
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            Array.from(containers.entries()).map(([id, entry]) => ({
              Id: id,
              Names: [`/${entry.name}`],
              State: entry.running ? "running" : "exited",
              Labels: { "hippo.managed": "true" },
            })),
          ),
        );
      }

      return HttpClientResponse.fromWeb(
        request,
        Response.json({ message: `Unhandled ${request.method} ${path}` }, { status: 404 }),
      );
    }),
  );

  return { client, recorder };
}

describe("BotVmManager & DockerBotVmDriver", () => {
  it.effect("enforces hardened Docker sandbox flags and persistent volumes for dedicated VMs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-vm-manager-" });
      const baseDir = path.join(rootDir, "base");
      const cwdDir = path.join(rootDir, "cwd");
      yield* fs.makeDirectory(cwdDir, { recursive: true });

      const { client, recorder } = makeFakeDockerClient();
      const envLayer = Layer.succeed(HostProcess.Environment, {
        HIPPO_DOCKER_PROXY_URL: "http://docker-proxy.local:2375",
        HIPPO_WORKER_IMAGE: "ghcr.io/generalmaupie/hippo-worker:test",
        HIPPO_VM_DOCKER_RUNTIME: "sysbox-runc",
      });
      const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const driverLayer = DockerBotVmDriver.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(envLayer),
        Layer.provide(NodeCrypto.layer),
      );
      const managerLayer = BotVmManager.layer.pipe(
        Layer.provide(driverLayer),
        Layer.provideMerge(configLayer),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const manager = yield* BotVmManager;

          expect(yield* manager.checkDriverHealth()).toBe(true);

          const dedicatedBot = makeBotSpec();
          const first = yield* manager.ensureVm(dedicatedBot, {
            controlPlaneUrl: "https://hippo.example.com",
            pairingToken: "pair-tok-1",
          });
          expect(first.status).toBe("running");
          expect(first.volumeName).toBe("hippo-bot-inner-loop-builder");
          expect(recorder.createdPayloads).toHaveLength(1);

          const created = recorder.createdPayloads[0]!.payload;
          expect(created.User).toBe("1000:1000");
          expect(created.Image).toBe("ghcr.io/generalmaupie/hippo-worker:test");
          expect(created.HostConfig.CapDrop).toEqual(["ALL"]);
          expect(created.HostConfig.SecurityOpt).toEqual(["no-new-privileges:true"]);
          expect(created.HostConfig.PidsLimit).toBe(512);
          expect(created.HostConfig.NetworkMode).toBe("hippo-sandboxes");
          expect(created.HostConfig.Runtime).toBe("sysbox-runc");
          expect(created.HostConfig.Binds).toContain("hippo-bot-inner-loop-builder:/workspace");

          // Second ensureVm on dedicated bot reuses the running container without creating a new one.
          const reused = yield* manager.ensureVm(dedicatedBot);
          expect(reused.containerId).toBe(first.containerId);
          expect(recorder.createdPayloads).toHaveLength(1);

          // Ephemeral bot omits persistent volumes and gets isolated per-run container creation.
          const ephemeralBot = makeBotSpec({
            id: "live-verifier",
            vm: {
              mode: "ephemeral",
              cpus: 2,
              memoryMb: 2048,
              idleStopMinutes: 0,
              persistBrowserProfile: false,
              egressPolicy: "none",
            },
          });
          const ephVm = yield* manager.ensureVm(ephemeralBot);
          expect(ephVm.volumeName).toBeUndefined();
          expect(ephVm.idleDeadlineAt).toBeUndefined();
          expect(recorder.createdPayloads).toHaveLength(2);
          const ephPayload = recorder.createdPayloads[1]!.payload;
          expect(ephPayload.HostConfig.Binds).toEqual([]);
          expect(ephPayload.HostConfig.NetworkMode).toBe("none");

          // Stopping ephemeral VM removes its container too.
          const stopped = yield* manager.stopVm("live-verifier");
          expect(Option.isSome(stopped)).toBe(true);
          if (Option.isSome(stopped)) {
            expect(stopped.value.status).toBe("stopped");
          }
          expect(recorder.stoppedIds).toContain(ephVm.containerId);
          expect(recorder.removedIds).toContain(ephVm.containerId);

          // Host mode VM records virtual host state without launching Docker containers.
          const hostBot = makeBotSpec({
            id: "host-helper",
            vm: {
              mode: "host",
              persistBrowserProfile: false,
              egressPolicy: "open",
            },
          });
          const hostVm = yield* manager.ensureVm(hostBot);
          expect(hostVm.mode).toBe("host");
          expect(hostVm.containerId).toBeUndefined();
          expect(recorder.createdPayloads).toHaveLength(2);
        }).pipe(Effect.provide(managerLayer)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reaps idle VMs once their deadline passes and cleans up orphan containers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-vm-reap-" });
      const baseDir = path.join(rootDir, "base");
      const cwdDir = path.join(rootDir, "cwd");
      yield* fs.makeDirectory(cwdDir, { recursive: true });

      const { client, recorder } = makeFakeDockerClient();
      const envLayer = Layer.succeed(HostProcess.Environment, {
        HIPPO_DOCKER_PROXY_URL: "http://docker-proxy.local:2375",
      });
      const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const driverLayer = DockerBotVmDriver.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        Layer.provide(envLayer),
        Layer.provide(NodeCrypto.layer),
      );
      const managerLayer = BotVmManager.layer.pipe(
        Layer.provide(driverLayer),
        Layer.provideMerge(configLayer),
        Layer.provide(NodeServices.layer),
      );

      yield* Effect.scoped(
        Effect.gen(function* () {
          const manager = yield* BotVmManager;
          const config = yield* ServerConfig;

          const bot = makeBotSpec({ id: "reap-target" });
          const started = yield* manager.startVm(bot);
          expect(started.status).toBe("running");

          // Force deadline into the past inside vms.json.
          const vmsPath = path.join(config.stateDir, "hippo", "vms.json");
          const persisted = yield* fs.readFileString(vmsPath);
          const patched = persisted.replace(started.idleDeadlineAt!, "1969-12-31T00:00:00.000Z");
          yield* fs.writeFileString(vmsPath, patched);

          // Also create an orphan managed container directly in fake Docker daemon.
          const orphanRes = yield* client.execute(
            HttpClientRequest.post(
              "http://docker-proxy.local:2375/containers/create?name=orphan",
            ).pipe(
              HttpClientRequest.bodyText(
                '{"Image":"img","User":"1000:1000","Labels":{"hippo.managed":"true"},"Env":[],"HostConfig":{"CapDrop":["ALL"],"SecurityOpt":["no-new-privileges:true"],"PidsLimit":512,"NanoCpus":1000000000,"Memory":536870912,"NetworkMode":"hippo-sandboxes","Binds":[]}}',
                "application/json",
              ),
            ),
          );
          const orphanJson = yield* orphanRes.text;
          expect(orphanJson).toContain("cid-");

          const reaped = yield* manager.reapIdleVms();
          expect(reaped).toEqual(["reap-target"]);
          expect(recorder.stoppedIds).toContain(started.containerId);

          const cleaned = yield* manager.cleanupOrphans();
          expect(cleaned.length).toBeGreaterThanOrEqual(1);
        }).pipe(Effect.provide(managerLayer)),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
