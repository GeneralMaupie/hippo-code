import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { McpInvocationContext, type McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { BotRegistryService, STARTER_BOT_SPECS } from "./BotRegistryService.ts";
import {
  clearAllBotThreads,
  clearBotThread,
  getBotIdForThread,
  getHippoBotIdFromCurrentFiber,
  isHippoBotInvocation,
  registerBotThread,
} from "./BotThreadContext.ts";

const decodeThreadId = Schema.decodeSync(ThreadId);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeSync(ProviderInstanceId);

function makeTestScope(threadId?: ThreadId): McpInvocationScope {
  return {
    environmentId: decodeEnvironmentId("env-test"),
    capabilities: new Set(),
    issuedAt: 0,
    requestNamespace: "test-ns",
    thread: threadId
      ? {
          threadId,
          providerSessionId: "provider-session-1",
          providerInstanceId: decodeProviderInstanceId("provider-1"),
        }
      : undefined,
    client: undefined,
  };
}

describe("BotThreadContext", () => {
  it.effect("gates Hippo bot invocation strictly to registered bot threads", () =>
    Effect.sync(() => {
      clearAllBotThreads();
    }).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const botThreadId = decodeThreadId("thread-hippo-bot-1");
          const humanThreadId = decodeThreadId("thread-human-1");

          expect(isHippoBotInvocation()).toBe(false);

          registerBotThread(botThreadId, "builder");
          expect(getBotIdForThread(botThreadId)).toBe("builder");

          const asBot = yield* Effect.sync(() => ({
            isBot: isHippoBotInvocation(),
            botId: getHippoBotIdFromCurrentFiber(),
          })).pipe(Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)));
          expect(asBot).toEqual({ isBot: true, botId: "builder" });

          const asHuman = yield* Effect.sync(() => ({
            isBot: isHippoBotInvocation(),
            botId: getHippoBotIdFromCurrentFiber(),
          })).pipe(Effect.provideService(McpInvocationContext, makeTestScope(humanThreadId)));
          expect(asHuman).toEqual({ isBot: false, botId: undefined });

          const asOutsideClient = yield* Effect.sync(() => isHippoBotInvocation()).pipe(
            Effect.provideService(McpInvocationContext, makeTestScope(undefined)),
          );
          expect(asOutsideClient).toBe(false);

          clearBotThread(botThreadId);
          const afterClear = yield* Effect.sync(() => isHippoBotInvocation()).pipe(
            Effect.provideService(McpInvocationContext, makeTestScope(botThreadId)),
          );
          expect(afterClear).toBe(false);
        }),
      ),
    ),
  );
});

describe("BotRegistryService", () => {
  it.effect("seeds starter specs without overwriting existing user YAML edits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-bot-registry-" });
      const baseDir = path.join(rootDir, "base");
      const cwdDir = path.join(rootDir, "cwd");
      yield* fs.makeDirectory(cwdDir, { recursive: true });

      const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const serviceLayer = BotRegistryService.layer.pipe(
        Layer.provide(configLayer),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      const firstRun = yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const bots = yield* registry.listBots();
        expect(bots.length).toBeGreaterThanOrEqual(STARTER_BOT_SPECS.length);

        const builderOpt = yield* registry.getBot("inner-loop-builder");
        expect(Option.isSome(builderOpt)).toBe(true);
        if (Option.isSome(builderOpt)) {
          yield* registry.upsertBot({
            ...builderOpt.value,
            description: "Custom user-edited builder description",
          });
        }
        return bots.length;
      }).pipe(Effect.provide(serviceLayer));

      expect(firstRun).toBeGreaterThanOrEqual(STARTER_BOT_SPECS.length);

      const secondRunBuilder = yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        return yield* registry.getBot("inner-loop-builder");
      }).pipe(Effect.provide(serviceLayer));

      expect(Option.isSome(secondRunBuilder)).toBe(true);
      if (Option.isSome(secondRunBuilder)) {
        expect(secondRunBuilder.value.description).toBe("Custom user-edited builder description");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists evidence artifacts, run summaries, webhook matches, and blueprint toggles",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-bot-ops-" });
        const baseDir = path.join(rootDir, "base");
        const cwdDir = path.join(rootDir, "cwd");
        const hippoBotsDir = path.join(cwdDir, "hippo", "bots");
        const hippoBlueprintsDir = path.join(cwdDir, "hippo", "blueprints");
        yield* fs.makeDirectory(hippoBotsDir, { recursive: true });
        yield* fs.makeDirectory(hippoBlueprintsDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(hippoBlueprintsDir, "04-live-verify.ts"),
          "export const blueprint = 'verify';\n",
        );

        const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
          Layer.provide(NodeServices.layer),
        );
        const serviceLayer = BotRegistryService.layer.pipe(
          Layer.provideMerge(configLayer),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );

        yield* Effect.gen(function* () {
          const registry = yield* BotRegistryService;
          const config = yield* ServerConfig;

          const hookMatch = yield* registry.findBotByWebhookName("slack-bug");
          expect(Option.isSome(hookMatch)).toBe(true);
          if (Option.isSome(hookMatch)) {
            expect(hookMatch.value.id).toBe("benny-triage");
          }

          const artifact = yield* registry.recordEvidence({
            runId: "run-verify-1",
            botId: "live-verifier",
            summary: "All tests and UI smoke checks passed.",
            passed: true,
            checks: [{ name: "vp test", passed: true, detail: "24/24 passed" }],
            screenshotPaths: ["/tmp/screenshot.png"],
          });
          expect(artifact.runId).toBe("run-verify-1");

          const evidenceList = yield* registry.listEvidence("run-verify-1");
          expect(evidenceList).toHaveLength(1);
          expect(evidenceList[0]?.summary).toBe("All tests and UI smoke checks passed.");

          yield* registry.recordRunSummary({
            runId: "run-verify-1",
            workflow: "hippo-live-verify",
            title: "Verify PR #12",
            stage: "verify",
            status: "completed",
            botId: "live-verifier",
            evidenceCount: 0,
            startedAt: "2026-12-13T10:00:00.000Z",
            updatedAt: "2026-12-13T10:05:00.000Z",
          });

          const runs = yield* registry.listRunSummaries();
          expect(runs).toHaveLength(1);
          expect(runs[0]?.evidenceCount).toBe(1);

          const toggled = yield* registry.toggleBlueprint("hippo-live-verify", {
            enabled: true,
            trustLevel: "auto_merge",
          });
          expect(toggled.enabled).toBe(true);
          expect(toggled.trustLevel).toBe("auto_merge");
          expect(yield* fs.exists(path.join(config.workflowsDir, "04-live-verify.ts"))).toBe(true);
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
