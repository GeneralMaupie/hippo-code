import {
  BlueprintToggleInput,
  BotRunTriggerInput,
  BotSpec,
  type FactoryRunSummary,
  type HippoBotWithVm,
  type HippoHealthStatus,
  type HostConnectInfo,
  ResolveApprovalInput,
} from "@hippo/factory";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import packageJson from "../../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../../config.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { BotRegistryService } from "../bots/BotRegistryService.ts";
import { ReviewerGuardService } from "../guard/ReviewerGuardService.ts";
import { readPublicUrl, resolvePublicPairingUrl, validatePublicBaseUrl } from "../publicUrl.ts";
import { BotVmManager } from "../vm/BotVmManager.ts";
import {
  escapePowerShellSingleQuoted,
  escapeShellSingleQuoted,
  layerInstallerRoutes,
} from "./installerRoutes.ts";

const DEFAULT_UPSTREAM_VERSION = "v0.1.16";
const JSON_CONTENT_HEADER = { "cache-control": "no-store" } as const;

const decodeBotSpecJson = Schema.decodeUnknownEffect(Schema.fromJsonString(BotSpec));
const decodeBotRunTriggerJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BotRunTriggerInput),
);
const decodeResolveApprovalJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ResolveApprovalInput),
);
const decodeBlueprintToggleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BlueprintToggleInput),
);

function jsonResponse(body: unknown, status = 200): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: JSON_CONTENT_HEADER,
  });
}

function jsonError(status: number, error: string, message: string) {
  return jsonResponse({ error, message }, status);
}

const authenticateScope = Effect.fn("HippoHttp.authenticateScope")(function* (
  request: HttpServerRequest.HttpServerRequest,
  requiredScope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
) {
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const authResult = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.map((session) => ({ ok: true as const, session })),
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      Effect.succeed({
        ok: false as const,
        response: jsonError(
          401,
          "unauthorized",
          EnvironmentAuth.serverAuthCredentialReason(error) ?? "Authentication required.",
        ),
      }),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, () =>
      Effect.succeed({
        ok: false as const,
        response: jsonError(500, "internal_error", "Failed to verify authentication session."),
      }),
    ),
  );
  if (!authResult.ok) {
    return authResult;
  }
  if (!authResult.session.scopes.includes(requiredScope)) {
    return {
      ok: false as const,
      response: jsonError(403, "forbidden", `Missing required scope: ${requiredScope}.`),
    };
  }
  return { ok: true as const, session: authResult.session };
});

function readPathname(request: HttpServerRequest.HttpServerRequest): string {
  const qIndex = request.url.indexOf("?");
  return qIndex === -1 ? request.url : request.url.slice(0, qIndex);
}

function splitTailSegments(pathname: string, prefix: string): Array<string> {
  if (!pathname.startsWith(prefix)) {
    return [];
  }
  const rest = pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "");
  if (rest.length === 0) {
    return [];
  }
  return rest.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

const readBodyOrDefault = Effect.fn("HippoHttp.readBodyOrDefault")(function* (
  request: HttpServerRequest.HttpServerRequest,
  fallbackJson?: string,
) {
  const raw = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
  if (raw.trim().length === 0 && fallbackJson !== undefined) {
    return fallbackJson;
  }
  return raw;
});

const readUpstreamVersion = Effect.fn("HippoHttp.readUpstreamVersion")(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    path.join(config.cwd, ".hippo-upstream-version"),
    path.join(path.dirname(config.cwd), ".hippo-upstream-version"),
    path.join(path.dirname(path.dirname(config.cwd)), ".hippo-upstream-version"),
    "/opt/hippo/.hippo-upstream-version",
  ];
  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (!exists) continue;
    const content = yield* fs.readFileString(candidate).pipe(Effect.option);
    if (Option.isSome(content) && content.value.trim().length > 0) {
      return content.value.trim();
    }
  }
  return DEFAULT_UPSTREAM_VERSION;
});

const resolveEffectivePublicUrl = Effect.fn("HippoHttp.resolveEffectivePublicUrl")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const configured = yield* readPublicUrl().pipe(Effect.orElseSucceed(() => Option.none<string>()));
  if (Option.isSome(configured)) {
    return configured.value;
  }
  const parsed = Option.getOrUndefined(requestUrl(request));
  if (parsed !== undefined) {
    const validated = yield* validatePublicBaseUrl(parsed.origin).pipe(Effect.option);
    if (Option.isSome(validated)) {
      return validated.value;
    }
  }
  return "http://127.0.0.1:3773";
});

const handleHealth = Effect.gen(function* () {
  const upstreamVersion = yield* readUpstreamVersion();
  const configuredUrl = yield* readPublicUrl().pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const status: HippoHealthStatus = {
    ok: true,
    app: "Hippo Code",
    version: packageJson.version,
    upstreamVersion,
    ...(Option.isSome(configuredUrl) ? { publicUrl: configuredUrl.value } : {}),
  };
  return jsonResponse(status, 200);
});

const handleBotsCollection = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* authenticateScope(
    request,
    request.method === "GET" ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope,
  );
  if (!auth.ok) return auth.response;

  const registry = yield* BotRegistryService;
  const vmManager = yield* BotVmManager;

  if (request.method === "GET") {
    const bots = yield* registry.listBots().pipe(Effect.orDie);
    const vms = yield* vmManager.listVms().pipe(Effect.orDie);
    const vmByBot = new Map(vms.map((vm) => [vm.botId, vm]));
    const items: Array<HippoBotWithVm> = bots.map((bot) => ({
      bot,
      vm: vmByBot.get(bot.id) ?? null,
    }));
    return jsonResponse({ bots: items }, 200);
  }

  if (request.method === "POST") {
    const raw = yield* readBodyOrDefault(request);
    const decoded = yield* decodeBotSpecJson(raw).pipe(Effect.option);
    if (Option.isNone(decoded)) {
      return jsonError(400, "invalid_bot_spec", "Request body is not a valid BotSpec JSON object.");
    }
    const saved = yield* registry.upsertBot(decoded.value).pipe(
      Effect.map((bot) => ({ ok: true as const, bot })),
      Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
    );
    if (!saved.ok) {
      return jsonError(400, "bot_save_failed", saved.message);
    }
    const vm = yield* vmManager.getVm(saved.bot.id).pipe(Effect.orElseSucceed(() => Option.none()));
    return jsonResponse({ bot: saved.bot, vm: Option.getOrNull(vm) }, 201);
  }

  return jsonError(405, "method_not_allowed", `Unsupported method ${request.method}.`);
});

const handleBotItem = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const segments = splitTailSegments(readPathname(request), "/api/hippo/bots/");
  if (segments.length === 0) {
    return jsonError(404, "not_found", "Bot route not found.");
  }

  const botId = segments[0]!;
  const isRead = request.method === "GET";
  const auth = yield* authenticateScope(
    request,
    isRead ? AuthOrchestrationReadScope : AuthOrchestrationOperateScope,
  );
  if (!auth.ok) return auth.response;

  const registry = yield* BotRegistryService;
  const vmManager = yield* BotVmManager;

  // GET/PUT/DELETE /api/hippo/bots/:id
  if (segments.length === 1) {
    if (request.method === "GET") {
      const botOpt = yield* registry.getBot(botId).pipe(Effect.option);
      if (Option.isNone(botOpt) || Option.isNone(botOpt.value)) {
        return jsonError(404, "bot_not_found", `Bot '${botId}' not found.`);
      }
      const vm = yield* vmManager.getVm(botId).pipe(Effect.orElseSucceed(() => Option.none()));
      return jsonResponse({ bot: botOpt.value.value, vm: Option.getOrNull(vm) }, 200);
    }

    if (request.method === "PUT") {
      const raw = yield* readBodyOrDefault(request);
      const decoded = yield* decodeBotSpecJson(raw).pipe(Effect.option);
      if (Option.isNone(decoded)) {
        return jsonError(
          400,
          "invalid_bot_spec",
          "Request body is not a valid BotSpec JSON object.",
        );
      }
      if (decoded.value.id !== botId) {
        return jsonError(400, "bot_id_mismatch", "BotSpec.id must match URL parameter.");
      }
      const saved = yield* registry.upsertBot(decoded.value).pipe(
        Effect.map((bot) => ({ ok: true as const, bot })),
        Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
      );
      if (!saved.ok) {
        return jsonError(400, "bot_save_failed", saved.message);
      }
      const vm = yield* vmManager.getVm(botId).pipe(Effect.orElseSucceed(() => Option.none()));
      return jsonResponse({ bot: saved.bot, vm: Option.getOrNull(vm) }, 200);
    }

    if (request.method === "DELETE") {
      yield* vmManager.removeVm(botId).pipe(Effect.ignore);
      const deleted = yield* registry.deleteBot(botId).pipe(
        Effect.map((removed) => ({ ok: true as const, deleted: removed })),
        Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
      );
      if (!deleted.ok) {
        return jsonError(400, "bot_delete_failed", deleted.message);
      }
      if (!deleted.deleted) {
        return jsonError(404, "bot_not_found", `Bot '${botId}' not found.`);
      }
      return jsonResponse({ deleted: true, id: botId }, 200);
    }

    return jsonError(405, "method_not_allowed", `Unsupported method ${request.method}.`);
  }

  // POST /api/hippo/bots/:id/vm/start | /api/hippo/bots/:id/vm/stop
  if (segments.length === 3 && segments[1] === "vm" && request.method === "POST") {
    const op = segments[2]!;
    if (op === "start") {
      const botOpt = yield* registry.getBot(botId).pipe(Effect.option);
      if (Option.isNone(botOpt) || Option.isNone(botOpt.value)) {
        return jsonError(404, "bot_not_found", `Bot '${botId}' not found.`);
      }
      const publicUrl = yield* resolveEffectivePublicUrl(request);
      const started = yield* vmManager
        .startVm(botOpt.value.value, { controlPlaneUrl: publicUrl })
        .pipe(
          Effect.map((vm) => ({ ok: true as const, vm })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        );
      if (!started.ok) {
        return jsonError(502, "vm_start_failed", started.message);
      }
      return jsonResponse({ vm: started.vm }, 200);
    }

    if (op === "stop") {
      const stopped = yield* vmManager.stopVm(botId).pipe(
        Effect.map((vm) => ({ ok: true as const, vm })),
        Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
      );
      if (!stopped.ok) {
        return jsonError(502, "vm_stop_failed", stopped.message);
      }
      if (Option.isNone(stopped.vm)) {
        const botOpt = yield* registry.getBot(botId).pipe(Effect.option);
        const mode =
          Option.isSome(botOpt) && Option.isSome(botOpt.value)
            ? botOpt.value.value.vm.mode
            : ("dedicated" as const);
        return jsonResponse({
          vm: {
            vmId: `vm-${botId}`,
            botId,
            mode,
            driver: "docker",
            status: "stopped",
            lastActivityAt: DateTime.formatIso(yield* DateTime.now),
          },
        });
      }
      return jsonResponse({ vm: stopped.vm.value }, 200);
    }
  }

  // POST /api/hippo/bots/:id/run
  if (segments.length === 2 && segments[1] === "run" && request.method === "POST") {
    const botOpt = yield* registry.getBot(botId).pipe(Effect.option);
    if (Option.isNone(botOpt) || Option.isNone(botOpt.value)) {
      return jsonError(404, "bot_not_found", `Bot '${botId}' not found.`);
    }
    const bot = botOpt.value.value;
    if (!bot.enabled) {
      return jsonError(409, "bot_disabled", `Bot '${botId}' is disabled.`);
    }

    const raw = yield* readBodyOrDefault(request, "{}");
    const triggerInput = yield* decodeBotRunTriggerJson(raw).pipe(Effect.option);
    if (Option.isNone(triggerInput)) {
      return jsonError(400, "invalid_run_payload", "Invalid BotRunTriggerInput JSON.");
    }

    const random = yield* SecureRandom.SecureRandom;
    const idempotencyKey = yield* random.uuidV4();
    const publicUrl = yield* resolveEffectivePublicUrl(request);

    if (bot.vm.mode !== "host") {
      yield* vmManager.ensureVm(bot, { runKey: idempotencyKey, controlPlaneUrl: publicUrl }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Hippo bot VM ensureVm skipped during manual run", {
            botId,
            cause,
          }),
        ),
      );
    }

    const workflowName = bot.workflowName ?? `hippo-bot-${bot.id}`;
    const workflowsOpt = yield* Effect.serviceOption(Workflows.Workflows);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const payload = {
      botId: bot.id,
      ...(triggerInput.value.prompt !== undefined ? { prompt: triggerInput.value.prompt } : {}),
      ...(triggerInput.value.project !== undefined ? { project: triggerInput.value.project } : {}),
      ...(triggerInput.value.input !== undefined ? { input: triggerInput.value.input } : {}),
    };

    const startedRun = Option.isSome(workflowsOpt)
      ? yield* workflowsOpt.value
          .start(workflowName, payload, { idempotencyKey })
          .pipe(Effect.option)
      : Option.none<{ readonly runId: string }>();

    const runId = Option.isSome(startedRun)
      ? startedRun.value.runId
      : `run-${idempotencyKey.slice(0, 18)}`;

    const summary: FactoryRunSummary = {
      runId,
      workflow: workflowName,
      title: triggerInput.value.prompt?.slice(0, 80) || `${bot.name} run`,
      stage: "build",
      status: Option.isSome(startedRun) ? "running" : "queued",
      botId: bot.id,
      evidenceCount: 0,
      startedAt: nowIso,
      updatedAt: nowIso,
    };
    yield* registry.recordRunSummary(summary).pipe(Effect.orDie);
    return jsonResponse({ runId, summary }, 202);
  }

  return jsonError(404, "not_found", "Bot sub-route not found.");
});

const handleRunsCollection = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET") {
    return jsonError(405, "method_not_allowed", "Use GET for runs list.");
  }
  const auth = yield* authenticateScope(request, AuthOrchestrationReadScope);
  if (!auth.ok) return auth.response;

  const registry = yield* BotRegistryService;
  const recorded = yield* registry.listRunSummaries().pipe(Effect.orDie);
  const seen = new Map(recorded.map((run) => [run.runId, run]));

  const workflowsOpt = yield* Effect.serviceOption(Workflows.Workflows);
  if (Option.isSome(workflowsOpt)) {
    const liveRuns = yield* workflowsOpt.value
      .list({ limit: 100 })
      .pipe(Effect.orElseSucceed(() => []));
    for (const live of liveRuns) {
      if (seen.has(live.runId)) {
        const current = seen.get(live.runId)!;
        seen.set(live.runId, {
          ...current,
          status: live.status,
          updatedAt: live.updatedAt,
          ...(live.endedAt !== null ? { endedAt: live.endedAt } : {}),
        });
      } else {
        seen.set(live.runId, {
          runId: live.runId,
          workflow: live.workflow,
          title: live.title || live.workflow,
          stage: "build",
          status: live.status,
          evidenceCount: 0,
          startedAt: live.startedAt,
          updatedAt: live.updatedAt,
          ...(live.endedAt !== null ? { endedAt: live.endedAt } : {}),
        });
      }
    }
  }

  const runs = Array.from(seen.values()).toSorted((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
  return jsonResponse({ runs }, 200);
});

const handleRunEvidence = Effect.fn("HippoHttp.handleRunEvidence")(function* (prefix: string) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET") {
    return jsonError(405, "method_not_allowed", "Use GET for evidence.");
  }
  const auth = yield* authenticateScope(request, AuthOrchestrationReadScope);
  if (!auth.ok) return auth.response;

  const segments = splitTailSegments(readPathname(request), prefix);
  if (segments.length !== 2 || segments[1] !== "evidence") {
    return jsonError(404, "not_found", "Run evidence route not found.");
  }
  const runId = segments[0]!;
  const registry = yield* BotRegistryService;
  const items = yield* registry.listEvidence(runId).pipe(
    Effect.map((evidence) => ({ ok: true as const, evidence })),
    Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
  );
  if (!items.ok) {
    return jsonError(400, "invalid_run_id", items.message);
  }
  return jsonResponse({ evidence: items.evidence, artifacts: items.evidence }, 200);
});

const handleApprovalsCollection = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET") {
    return jsonError(405, "method_not_allowed", "Use GET for approvals list.");
  }
  const auth = yield* authenticateScope(request, AuthOrchestrationReadScope);
  if (!auth.ok) return auth.response;

  const guard = yield* ReviewerGuardService;
  const statusFilter = Option.getOrUndefined(requestUrl(request))?.searchParams.get("status");
  const approvals =
    statusFilter === "pending"
      ? yield* guard.listPending().pipe(Effect.orDie)
      : yield* guard.listAll().pipe(Effect.orDie);
  return jsonResponse({ approvals }, 200);
});

const handleApprovalItem = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const segments = splitTailSegments(readPathname(request), "/api/hippo/approvals/");
  if (segments.length !== 2 || segments[1] !== "resolve" || request.method !== "POST") {
    return jsonError(404, "not_found", "Approval route not found.");
  }

  const auth = yield* authenticateScope(request, AuthOrchestrationOperateScope);
  if (!auth.ok) return auth.response;

  const raw = yield* readBodyOrDefault(request);
  const decoded = yield* decodeResolveApprovalJson(raw).pipe(Effect.option);
  if (Option.isNone(decoded)) {
    return jsonError(400, "invalid_resolution", "Invalid ResolveApprovalInput JSON.");
  }

  const guard = yield* ReviewerGuardService;
  const resolved = yield* guard.resolve(segments[0]!, decoded.value).pipe(
    Effect.map((approval) => ({ ok: true as const, approval })),
    Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
  );
  if (!resolved.ok) {
    return jsonError(400, "approval_resolve_failed", resolved.message);
  }
  return jsonResponse({ approval: resolved.approval }, 200);
});

const handleBlueprintsCollection = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET") {
    return jsonError(405, "method_not_allowed", "Use GET for blueprints list.");
  }
  const auth = yield* authenticateScope(request, AuthOrchestrationReadScope);
  if (!auth.ok) return auth.response;

  const registry = yield* BotRegistryService;
  const blueprints = yield* registry.listBlueprints().pipe(Effect.orDie);
  return jsonResponse({ blueprints }, 200);
});

const handleBlueprintItem = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const segments = splitTailSegments(readPathname(request), "/api/hippo/blueprints/");
  const isPostToggle =
    request.method === "POST" && segments.length === 2 && segments[1] === "toggle";
  const isPatch = request.method === "PATCH" && segments.length === 1;
  if (!isPostToggle && !isPatch) {
    return jsonError(404, "not_found", "Blueprint route not found.");
  }

  const auth = yield* authenticateScope(request, AuthOrchestrationOperateScope);
  if (!auth.ok) return auth.response;

  const raw = yield* readBodyOrDefault(request);
  const decoded = yield* decodeBlueprintToggleJson(raw).pipe(Effect.option);
  if (Option.isNone(decoded)) {
    return jsonError(400, "invalid_toggle", "Invalid BlueprintToggleInput JSON.");
  }

  const registry = yield* BotRegistryService;
  const updated = yield* registry.toggleBlueprint(segments[0]!, decoded.value).pipe(
    Effect.map((blueprint) => ({ ok: true as const, blueprint })),
    Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
  );
  if (!updated.ok) {
    return jsonError(400, "blueprint_toggle_failed", updated.message);
  }
  return jsonResponse({ blueprint: updated.blueprint }, 200);
});

const handleHostConnect = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET" && request.method !== "POST") {
    return jsonError(405, "method_not_allowed", "Use GET or POST for host connect info.");
  }

  const auth = yield* authenticateScope(
    request,
    request.method === "POST" ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope,
  );
  if (!auth.ok) return auth.response;

  const publicUrl = yield* resolveEffectivePublicUrl(request);
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const issued = yield* serverAuth
    .createPairingLink({
      scopes: AuthStandardClientScopes,
      subject: "one-time-token",
      label: "hippo-host",
    })
    .pipe(Effect.orDie);

  const pairingUrl = yield* resolvePublicPairingUrl(publicUrl, issued.credential).pipe(
    Effect.orElseSucceed(() => publicUrl),
  );
  const shUrl = escapeShellSingleQuoted(publicUrl);
  const shToken = escapeShellSingleQuoted(issued.credential);
  const psUrl = escapePowerShellSingleQuoted(publicUrl);
  const psToken = escapePowerShellSingleQuoted(issued.credential);

  const info: HostConnectInfo = {
    publicUrl,
    pairingToken: issued.credential,
    pairingUrl,
    clientCommandSh: `curl -fsSL '${shUrl}/install/host.sh' | bash -s -- --server '${shUrl}' --pair '${shToken}'`,
    clientCommandPs1: `irm '${psUrl}/install/host.ps1' -OutFile $env:TEMP\\hippo-host.ps1; & $env:TEMP\\hippo-host.ps1 -Server '${psUrl}' -Pair '${psToken}'`,
    workerCommandSh: `curl -fsSL '${shUrl}/install/host.sh' | bash -s -- --worker --server '${shUrl}' --pairing-code '${shToken}'`,
    expiresAt: DateTime.formatIso(issued.expiresAt),
  };
  return jsonResponse(info, 200);
});

export const layerHippoRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/api/health", handleHealth),
  HttpRouter.add("GET", "/api/hippo/health", handleHealth),
  HttpRouter.add("*", "/api/hippo/bots", handleBotsCollection),
  HttpRouter.add("*", "/api/hippo/bots/*", handleBotItem),
  HttpRouter.add("GET", "/api/hippo/runs", handleRunsCollection),
  HttpRouter.add("GET", "/api/hippo/factory/runs", handleRunsCollection),
  HttpRouter.add("GET", "/api/hippo/runs/*", handleRunEvidence("/api/hippo/runs/")),
  HttpRouter.add("GET", "/api/hippo/factory/runs/*", handleRunEvidence("/api/hippo/factory/runs/")),
  HttpRouter.add("GET", "/api/hippo/approvals", handleApprovalsCollection),
  HttpRouter.add("POST", "/api/hippo/approvals/*", handleApprovalItem),
  HttpRouter.add("GET", "/api/hippo/blueprints", handleBlueprintsCollection),
  HttpRouter.add("*", "/api/hippo/blueprints/*", handleBlueprintItem),
  HttpRouter.add("*", "/api/hippo/host/connect", handleHostConnect),
  HttpRouter.add("*", "/api/hippo/host-connect", handleHostConnect),
);

export const HippoHttp = {
  layer: Layer.mergeAll(layerInstallerRoutes, layerHippoRoutes),
};
