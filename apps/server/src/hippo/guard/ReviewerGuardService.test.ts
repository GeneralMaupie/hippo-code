import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type BotSpec } from "@hippo/factory";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { ReviewerGuardService } from "./ReviewerGuardService.ts";

function makeBot(overrides?: Partial<BotSpec>): BotSpec {
  return {
    id: "inner-loop-builder",
    name: "Inner-Loop Builder",
    role: "Builder",
    description: "Executes specs cleanly.",
    enabled: true,
    systemPrompt: "Build cleanly.",
    skills: ["poteto-mode"],
    modelRouting: { default: "claude:claude-sonnet-4-5" },
    vm: {
      mode: "dedicated",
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
      maxRetriesPerTask: 3,
    },
    guardRules: [
      {
        id: "allow-workflow-broad",
        pattern: "workflow:*",
        action: "allow",
        reason: "Broad allow for workflows",
      },
      {
        id: "ask-merge",
        pattern: "workflow:merge*",
        action: "ask",
        reason: "Merges always require human confirmation",
      },
      {
        id: "deny-prod-deploy",
        pattern: "workflow:merge:prod*",
        action: "deny",
        reason: "Never touch production directly",
      },
    ],
    triggers: [{ type: "manual" }],
    ...overrides,
  };
}

describe("ReviewerGuardService", () => {
  it.effect("enforces deny > ask > allow precedence and fail-closed defaults", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-guard-eval-" });
      const baseDir = path.join(rootDir, "base");
      const cwdDir = path.join(rootDir, "cwd");
      yield* fs.makeDirectory(cwdDir, { recursive: true });

      const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const guardLayer = ReviewerGuardService.layer.pipe(
        Layer.provide(configLayer),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      yield* Effect.gen(function* () {
        const guard = yield* ReviewerGuardService;
        const bot = makeBot();

        const denyDecision = guard.evaluate(bot, "workflow:merge:prod-release");
        expect(denyDecision.action).toBe("deny");
        expect(denyDecision.matchedRuleId).toBe("deny-prod-deploy");

        const askDecision = guard.evaluate(bot, "workflow:merge:staging");
        expect(askDecision.action).toBe("ask");
        expect(askDecision.matchedRuleId).toBe("ask-merge");

        const allowDecision = guard.evaluate(bot, "workflow:start:hippo-live-verify");
        expect(allowDecision.action).toBe("allow");
        expect(allowDecision.matchedRuleId).toBe("allow-workflow-broad");

        // Fail-closed fallback on unmatched sensitive action even with empty rules.
        const bareBot = makeBot({ guardRules: [] });
        expect(guard.evaluate(bareBot, "vm:takeover:inner-loop-builder").action).toBe("ask");
        expect(guard.evaluate(bareBot, "pr:merge:42").action).toBe("ask");
        expect(guard.evaluate(bareBot, "evidence:record").action).toBe("allow");

        // Observe trust level forbids sensitive mutating actions and asks on unmatched writes.
        const observer = makeBot({ trustLevel: "observe", guardRules: [] });
        expect(guard.evaluate(observer, "pr:merge:42").action).toBe("deny");
        expect(guard.evaluate(observer, "bot:invoke:inner-loop-builder").action).toBe("ask");
        expect(guard.evaluate(observer, "workflow:status").action).toBe("allow");
      }).pipe(Effect.provide(guardLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("persists approvals across restarts and wakes Deferred waiters on resolve", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-guard-persist-" });
      const baseDir = path.join(rootDir, "base");
      const cwdDir = path.join(rootDir, "cwd");
      yield* fs.makeDirectory(cwdDir, { recursive: true });

      const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const guardLayer = ReviewerGuardService.layer.pipe(
        Layer.provide(configLayer),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      const approvalId = yield* Effect.gen(function* () {
        const guard = yield* ReviewerGuardService;
        const req = yield* guard.requestApproval({
          kind: "guard",
          botId: "inner-loop-builder",
          runId: "run-42",
          action: "pr:merge:42",
          target: "PR #42",
          summary: "Approve PR merge after verification",
          reason: "Ready-to-merge gate",
        });
        expect(req.approval.status).toBe("pending");
        expect((yield* guard.listPending()).length).toBe(1);

        const waiterFiber = yield* req.awaitResolution.pipe(Effect.forkChild);
        const resolved = yield* guard.resolve(req.approval.id, {
          decision: "approved",
          note: "Verified screenshots look clean",
        });
        expect(resolved.status).toBe("approved");
        expect(resolved.resolutionNote).toBe("Verified screenshots look clean");

        const resolution = yield* Fiber.join(waiterFiber);
        expect(resolution).toEqual({
          decision: "approved",
          note: "Verified screenshots look clean",
        });
        return req.approval.id;
      }).pipe(Effect.provide(guardLayer));

      // Fresh service instance reloads persisted resolution from approvals.json.
      yield* Effect.gen(function* () {
        const guard = yield* ReviewerGuardService;
        expect(yield* guard.listPending()).toHaveLength(0);
        const loaded = yield* guard.getApproval(approvalId);
        expect(Option.isSome(loaded)).toBe(true);
        if (Option.isSome(loaded)) {
          expect(loaded.value.status).toBe("approved");
        }
      }).pipe(Effect.provide(guardLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
