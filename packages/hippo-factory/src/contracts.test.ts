import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  BotSpec,
  BotVmRecord,
  FactoryBlueprintSummary,
  FactoryRunSummary,
  GuardDecision,
  PendingApproval,
  VerificationArtifact,
} from "./contracts.ts";

const decodeBotSpec = Schema.decodeUnknownSync(BotSpec);
const encodeBotSpec = Schema.encodeSync(BotSpec);
const decodeBotVmRecord = Schema.decodeSync(BotVmRecord);
const decodeGuardDecision = Schema.decodeSync(GuardDecision);
const decodePendingApproval = Schema.decodeSync(PendingApproval);
const decodeVerificationArtifact = Schema.decodeSync(VerificationArtifact);
const decodeFactoryRunSummary = Schema.decodeSync(FactoryRunSummary);
const decodeFactoryBlueprintSummary = Schema.decodeSync(FactoryBlueprintSummary);

describe("@hippo/factory contracts", () => {
  it("decodes and encodes a full BotSpec with triggers, vm, and guardRules", () => {
    const raw: unknown = {
      id: "benny-triage",
      name: "Benny Triage",
      role: "Intake & Bug Triage",
      description: "Reproduces incoming bug reports in an isolated browser VM.",
      enabled: true,
      systemPrompt: "Investigate root cause first. Never guess.",
      skills: ["poteto-mode", "how", "why"],
      modelRouting: {
        default: "claude:claude-sonnet-4-5",
        planner: "claude:claude-opus-4-5",
        reviewer: "codex:gpt-5",
      },
      vm: {
        mode: "dedicated",
        cpus: 2,
        memoryMb: 2048,
        idleStopMinutes: 15,
        persistBrowserProfile: true,
        egressPolicy: "open",
      },
      trustLevel: "draft_verify",
      permissions: {
        canStartWorkflows: ["outer-loop-spec", "inner-loop-build"],
        canProposeWorkflows: true,
        canInvokeBots: ["outer-loop-architect"],
        canManageOwnVm: true,
        maxConcurrentRuns: 2,
        maxRetriesPerTask: 3,
      },
      guardRules: [
        {
          id: "block-force-push",
          pattern: "shell:git push --force*",
          action: "deny",
          reason: "Force push is forbidden for factory bots.",
        },
        {
          id: "ask-merge",
          pattern: "workflow:merge*",
          action: "ask",
          reason: "Human sign-off required before merging.",
        },
      ],
      triggers: [
        { type: "webhook", name: "slack-bug", authScheme: "standard-webhooks" },
        { type: "issues", project: "default", labels: ["bug"] },
      ],
    };

    const decoded = decodeBotSpec(raw);
    expect(decoded.id).toBe("benny-triage");
    expect(decoded.vm.mode).toBe("dedicated");
    expect(decoded.guardRules).toHaveLength(2);

    const encoded = encodeBotSpec(decoded);
    expect(encoded.trustLevel).toBe("draft_verify");
  });

  it("validates BotVmRecord, PendingApproval, GuardDecision, and VerificationArtifact", () => {
    const vm = decodeBotVmRecord({
      vmId: "vm-1",
      botId: "live-verifier",
      mode: "ephemeral",
      driver: "docker",
      status: "running",
      environmentId: "env-123",
      lastActivityAt: "2026-12-13T19:00:00.000Z",
    });
    expect(vm.mode).toBe("ephemeral");

    const decision = decodeGuardDecision({
      action: "ask",
      matchedRuleId: "ask-merge",
      reason: "Needs operator review",
      approvalId: "apr-1",
    });
    expect(decision.action).toBe("ask");

    const approval = decodePendingApproval({
      id: "apr-1",
      kind: "vm-takeover",
      botId: "benny-triage",
      action: "vm:takeover",
      target: "staging-app",
      summary: "2FA login required on staging app",
      reason: "Interactive login needed",
      status: "pending",
      takeoverUrl: "https://hippo.example.com/environments/env-123",
      createdAt: "2026-12-13T19:00:00.000Z",
    });
    expect(approval.kind).toBe("vm-takeover");

    const artifact = decodeVerificationArtifact({
      id: "art-1",
      runId: "run-1",
      botId: "live-verifier",
      summary: "Verified login flow and duplicate export guard in Chromium",
      passed: true,
      checks: [{ name: "retry-export-dedupe", passed: true, detail: "1 row created" }],
      screenshotPaths: ["evidence/run-1/export.png"],
      createdAt: "2026-12-13T19:05:00.000Z",
    });
    expect(artifact.passed).toBe(true);

    const runSummary = decodeFactoryRunSummary({
      runId: "run-1",
      workflow: "hippo-live-verify",
      title: "Verify PR #42",
      stage: "verify",
      status: "completed",
      evidenceCount: 1,
      startedAt: "2026-12-13T19:00:00.000Z",
      updatedAt: "2026-12-13T19:05:00.000Z",
    });
    expect(runSummary.stage).toBe("verify");

    const blueprint = decodeFactoryBlueprintSummary({
      name: "hippo-benny-triage",
      fileName: "01-benny-triage.ts",
      title: "Benny Intake & Bug Triage",
      description: "Triage incoming bugs and dedupe reports.",
      stage: "intake",
      enabled: false,
      trustLevel: "draft_verify",
      webhookUrls: [],
    });
    expect(blueprint.stage).toBe("intake");
  });
});
