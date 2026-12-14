import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type BotSpec } from "@hippo/factory";
import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { McpSchema } from "effect/ai";

import { ServerConfig } from "../../config.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { BotRegistryService } from "../bots/BotRegistryService.ts";
import { clearAllBotThreads, registerBotThread } from "../bots/BotThreadContext.ts";
import { ReviewerGuardService } from "../guard/ReviewerGuardService.ts";
import { BotVmDriver } from "../vm/BotVmDriver.ts";
import { BotVmManager } from "../vm/BotVmManager.ts";
import { HippoBotHandlers, HippoBotToolkit } from "./HippoBotToolkit.ts";

const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeSync(ProviderInstanceId);

function makeTestScope(threadId?: ThreadId): McpInvocationScope {
  return {
    environmentId: decodeEnvironmentId("env-test"),
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
    requestNamespace: "hippo-test-ns",
    thread: threadId
      ? {
          threadId,
          providerSessionId: "provider-session-1",
          providerInstanceId: decodeProviderInstanceId("codex"),
        }
      : undefined,
    client: undefined,
  };
}

function makeFakeDriverLayer() {
  return Layer.succeed(
    BotVmDriver,
    BotVmDriver.of({
      kind: "docker",
      isAvailable: () => Effect.succeed(true),
      startVm: () => Effect.die("Unused in HippoBotToolkit unit tests"),
      stopVm: () => Effect.void,
      removeVm: () => Effect.void,
      inspectVm: () => Effect.succeedNone,
      listManagedVms: () => Effect.succeed([]),
    }),
  );
}

describe("HippoBotToolkit", () => {
  it.effect("hides all Hippo tools from human threads and outside clients", () =>
    Effect.gen(function* () {
      clearAllBotThreads();
      const botThreadId = decodeThreadId("thread-bot-only-1");
      const humanThreadId = decodeThreadId("thread-human-only-1");
      registerBotThread(botThreadId, "inner-loop-builder");

      for (const tool of Object.values(HippoBotToolkit.tools)) {
        const enabledWhen = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
        expect(enabledWhen).toBeDefined();

        const botEnabled = yield* Effect.sync(() => enabledWhen!({} as never)).pipe(
          Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
        );
        expect(botEnabled).toBe(true);

        const humanEnabled = yield* Effect.sync(() => enabledWhen!({} as never)).pipe(
          Effect.provideService(McpInvocationContext, makeTestScope(humanThreadId)),
        );
        expect(humanEnabled).toBe(false);

        const outsideEnabled = yield* Effect.sync(() => enabledWhen!({} as never)).pipe(
          Effect.provideService(McpInvocationContext, makeTestScope(undefined)),
        );
        expect(outsideEnabled).toBe(false);
      }
    }),
  );

  it.effect(
    "enforces bot permissions, Reviewer Guard gates, and verification evidence persistence",
    () =>
      Effect.gen(function* () {
        clearAllBotThreads();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-mcp-toolkit-" });
        const baseDir = path.join(rootDir, "base");
        const cwdDir = path.join(rootDir, "cwd");
        yield* fs.makeDirectory(cwdDir, { recursive: true });

        const botThreadId = decodeThreadId("thread-hippo-builder-1");
        const humanThreadId = decodeThreadId("thread-hippo-human-1");

        const startedCalls: Array<{ workflow: string; input: unknown; idempotencyKey: string }> =
          [];

        const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
          Layer.provide(NodeServices.layer),
        );
        const coreDeps = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
        const registryLayer = BotRegistryService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(coreDeps),
        );
        const guardLayer = ReviewerGuardService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(coreDeps),
        );
        const vmLayer = BotVmManager.layer.pipe(
          Layer.provide(makeFakeDriverLayer()),
          Layer.provide(configLayer),
          Layer.provide(NodeServices.layer),
        );
        const workflowsLayer = Layer.succeed(Workflows.Workflows, {
          start: (
            workflow: string,
            input: unknown,
            options: { readonly idempotencyKey: string },
          ) => {
            startedCalls.push({ workflow, input, idempotencyKey: options.idempotencyKey });
            return Effect.succeed({ runId: `wf-run-${startedCalls.length}` });
          },
          get: () => Effect.die("unused"),
          list: () => Effect.succeed([]),
          signal: () => Effect.succeed("delivered" as const),
          withdraw: () => Effect.succeed("not_open" as const),
          resume: () => Effect.void,
          cancel: () => Effect.void,
          stored: () => Effect.succeed([]),
          storeSet: () => Effect.void,
          storeDelete: () => Effect.void,
          questions: Effect.succeed([]),
          hooks: Effect.succeed([]),
          deliver: () => Effect.succeedNone,
        } as unknown as Workflows.Workflows["Service"]);

        const threadLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
          getThreadShell: (id: ThreadId) =>
            Effect.succeed(
              liveThreadShell(id, {
                activeRunId: RunId.make("run:live-1"),
              }),
            ),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

        const handlersLayer = McpToolAccess.HandlersLayer.layer(HippoBotHandlers.layer).pipe(
          Layer.provide(registryLayer),
          Layer.provide(guardLayer),
          Layer.provide(vmLayer),
          Layer.provide(workflowsLayer),
          Layer.provide(threadLayer),
          Layer.provide(coreDeps),
        );

        const fullLayer = Layer.mergeAll(
          handlersLayer,
          registryLayer,
          guardLayer,
          vmLayer,
          workflowsLayer,
          threadLayer,
          coreDeps,
        );

        yield* Effect.gen(function* () {
          const registry = yield* BotRegistryService;
          const guard = yield* ReviewerGuardService;
          const built = yield* HippoBotToolkit;

          const guardedBot: BotSpec = {
            id: "guarded-builder",
            name: "Guarded Builder",
            role: "Builder",
            description: "Tests workflow start guards.",
            enabled: true,
            systemPrompt: "Respect guard rules.",
            skills: ["poteto-mode"],
            modelRouting: { default: "claude:claude-sonnet-4-5" },
            vm: { mode: "host", persistBrowserProfile: false, egressPolicy: "open" },
            trustLevel: "draft_verify",
            permissions: {
              canStartWorkflows: ["hippo-live-verify", "hippo-needs-ask", "hippo-denied-wf"],
              canProposeWorkflows: true,
              canInvokeBots: ["live-verifier"],
              canManageOwnVm: true,
              maxConcurrentRuns: 2,
              maxRetriesPerTask: 2,
            },
            guardRules: [
              {
                id: "ask-rule",
                pattern: "workflow:start:hippo-needs-ask",
                action: "ask",
                reason: "Needs operator signoff",
              },
              {
                id: "deny-rule",
                pattern: "workflow:start:hippo-denied-wf",
                action: "deny",
                reason: "Explicitly blocked",
              },
            ],
            triggers: [{ type: "manual" }],
          };
          yield* registry.upsertBot(guardedBot);
          registerBotThread(botThreadId, "guarded-builder");

          // Human thread receives capability_denied if it ever invokes a handler directly.
          const humanCall = yield* built
            .handle("hippo_workflow_list", {})
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(humanThreadId)),
            );
          expect(humanCall.result).toMatchObject({ code: "capability_denied" });

          // Bot cannot start a workflow outside canStartWorkflows.
          const unpermittedCall = yield* built
            .handle("hippo_workflow_start", { workflow: "hippo-unrelated" })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
            );
          expect(unpermittedCall.result).toMatchObject({ code: "capability_denied" });

          // Guard 'deny' fails before calling Workflows.start.
          const deniedCall = yield* built
            .handle("hippo_workflow_start", { workflow: "hippo-denied-wf" })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
            );
          expect(deniedCall.result).toMatchObject({ code: "capability_denied" });
          expect(startedCalls).toHaveLength(0);

          // Guard 'ask' creates a pending approval instead of starting immediately.
          const askedCall = yield* built
            .handle("hippo_workflow_start", {
              workflow: "hippo-needs-ask",
              title: "Risky run",
            })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
            );
          expect(askedCall.result).toMatchObject({ status: "awaiting_approval" });
          expect((yield* guard.listPending()).length).toBe(1);
          expect(startedCalls).toHaveLength(0);

          // Guard 'allow' starts durable workflow and records factory run summary.
          const startedCall = yield* built
            .handle("hippo_workflow_start", {
              workflow: "hippo-live-verify",
              stage: "verify",
              title: "Verify sandbox",
            })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
            );
          expect(startedCall.result).toMatchObject({
            status: "started",
            runId: "wf-run-1",
          });
          expect(startedCalls).toHaveLength(1);

          // Recording verification evidence persists cleanly to BotRegistryService.
          const recordedCall = yield* built
            .handle("hippo_evidence_record", {
              runId: "wf-run-1",
              summary: "Headless smoke check passed",
              passed: true,
              checks: [{ name: "GET /api/health", passed: true }],
            })
            .pipe(
              Stream.unwrap,
              Stream.run(Sink.last()),
              Effect.flatMap(Effect.fromOption),
              Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
            );
          expect(recordedCall.result).toMatchObject({
            artifact: { botId: "guarded-builder", runId: "wf-run-1" },
          });
          expect((yield* registry.listEvidence("wf-run-1")).length).toBe(1);
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
