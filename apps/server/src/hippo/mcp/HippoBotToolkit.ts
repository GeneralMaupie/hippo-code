import {
  BotVmRecord,
  FactoryBlueprintSummary,
  FactoryRunSummary,
  FactoryStage,
  VerificationArtifact,
  VerificationCheckResult,
} from "@hippo/factory";
import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Workflows from "../../workflows/Workflows.ts";
import { BotRegistryService } from "../bots/BotRegistryService.ts";
import { getHippoBotIdFromCurrentFiber, isHippoBotInvocation } from "../bots/BotThreadContext.ts";
import { ReviewerGuardService } from "../guard/ReviewerGuardService.ts";
import { BotVmManager } from "../vm/BotVmManager.ts";

const mcpDenied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const mcpInvalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const mcpError = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const requireCallerBot = Effect.fn("HippoBotToolkit.requireCallerBot")(function* () {
  const botId = getHippoBotIdFromCurrentFiber();
  if (botId === undefined) {
    return yield* mcpDenied(
      "Hippo factory MCP tools are restricted to registered Hippo bot threads.",
    );
  }
  const registry = yield* BotRegistryService;
  const botOpt = yield* registry
    .getBot(botId)
    .pipe(Effect.mapError((err) => mcpError(err.message)));
  if (Option.isNone(botOpt)) {
    return yield* mcpDenied(`Registered Hippo bot '${botId}' no longer exists.`);
  }
  if (!botOpt.value.enabled) {
    return yield* mcpDenied(`Hippo bot '${botId}' is disabled.`);
  }
  return botOpt.value;
});

function hasPermissionEntry(list: ReadonlyArray<string>, target: string): boolean {
  return list.includes("*") || list.includes(target);
}

const HippoWorkflowListTool = Tool.make("hippo_workflow_list", {
  description:
    "List available Hippo factory blueprints and recent factory runs accessible to this bot.",
  parameters: Schema.Struct({
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Struct({
    botId: Schema.String,
    blueprints: Schema.Array(FactoryBlueprintSummary),
    runs: Schema.Array(FactoryRunSummary),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, BotRegistryService],
})
  .annotate(Tool.Title, "List Hippo factory workflows")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoWorkflowStartTool = Tool.make("hippo_workflow_start", {
  description:
    "Start a Hippo durable factory workflow authorized for this bot, subject to Reviewer Guard checks.",
  parameters: Schema.Struct({
    workflow: TrimmedNonEmptyString,
    title: Schema.optional(TrimmedNonEmptyString),
    stage: Schema.optional(FactoryStage),
    input: Schema.optional(Schema.Json),
    idempotencyKey: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["started", "awaiting_approval"]),
    runId: Schema.optional(Schema.String),
    approvalId: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
    Workflows.Workflows,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Start Hippo factory workflow")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoWorkflowSignalTool = Tool.make("hippo_workflow_signal", {
  description: "Send a durable workflow signal to wake a waiting step or channel.",
  parameters: Schema.Struct({
    runId: Schema.optional(TrimmedNonEmptyString),
    wait: Schema.optional(TrimmedNonEmptyString),
    workflow: Schema.optional(TrimmedNonEmptyString),
    channel: Schema.optional(TrimmedNonEmptyString),
    value: Schema.Json,
    signalId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["signaled", "awaiting_approval"]),
    delivery: Schema.optional(Schema.String),
    approvalId: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
    Workflows.Workflows,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Signal Hippo factory workflow")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoWorkflowStatusTool = Tool.make("hippo_workflow_status", {
  description:
    "Inspect status, summary, and verification evidence count for a factory workflow run.",
  parameters: Schema.Struct({
    runId: TrimmedNonEmptyString,
  }),
  success: Schema.Struct({
    runId: Schema.String,
    workflow: Schema.optional(Schema.String),
    status: Schema.String,
    evidenceCount: Schema.Int,
    summary: Schema.optional(FactoryRunSummary),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    BotRegistryService,
    Workflows.Workflows,
  ],
})
  .annotate(Tool.Title, "Get Hippo workflow run status")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoWorkflowProposeTool = Tool.make("hippo_workflow_propose", {
  description:
    "Propose a new reusable factory workflow blueprint for human approval in the Reviewer Guard inbox.",
  parameters: Schema.Struct({
    name: TrimmedNonEmptyString,
    title: TrimmedNonEmptyString,
    description: TrimmedNonEmptyString,
    code: TrimmedNonEmptyString,
    stage: Schema.optional(FactoryStage),
  }),
  success: Schema.Struct({
    status: Schema.Literal("proposed"),
    approvalId: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
  ],
})
  .annotate(Tool.Title, "Propose Hippo factory workflow")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoBotInvokeTool = Tool.make("hippo_bot_invoke", {
  description:
    "Delegate work to another Hippo factory bot listed in this bot's canInvokeBots permissions.",
  parameters: Schema.Struct({
    targetBotId: TrimmedNonEmptyString,
    prompt: Schema.optional(TrimmedNonEmptyString),
    input: Schema.optional(Schema.Json),
    idempotencyKey: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["started", "queued", "awaiting_approval"]),
    targetBotId: Schema.String,
    runId: Schema.optional(Schema.String),
    approvalId: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
    Workflows.Workflows,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Invoke another Hippo factory bot")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoBotPanelTool = Tool.make("hippo_bot_panel", {
  description:
    "Convene a bounded consultation across multiple allowed Hippo factory bots on a shared topic.",
  parameters: Schema.Struct({
    botIds: Schema.Array(TrimmedNonEmptyString),
    topic: TrimmedNonEmptyString,
    input: Schema.optional(Schema.Json),
  }),
  success: Schema.Struct({
    dispatches: Schema.Array(
      Schema.Struct({
        botId: Schema.String,
        status: Schema.Literals(["started", "queued", "awaiting_approval"]),
        runId: Schema.optional(Schema.String),
        approvalId: Schema.optional(Schema.String),
      }),
    ),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
    Workflows.Workflows,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Convene Hippo bot panel")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoVmStatusTool = Tool.make("hippo_vm_status", {
  description:
    "Inspect VM container state and Docker proxy health for this bot or an allowed peer.",
  parameters: Schema.Struct({
    botId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    botId: Schema.String,
    driverHealthy: Schema.Boolean,
    vm: Schema.NullOr(BotVmRecord),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, BotRegistryService, BotVmManager],
})
  .annotate(Tool.Title, "Inspect Hippo bot VM status")
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoVmRequestTakeoverTool = Tool.make("hippo_vm_request_human_takeover", {
  description:
    "Request an operator to take over a bot's live sandbox VM for login, 2FA, or manual inspection.",
  parameters: Schema.Struct({
    reason: TrimmedNonEmptyString,
    botId: Schema.optional(TrimmedNonEmptyString),
    runId: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    approvalId: Schema.String,
    takeoverUrl: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
    BotVmManager,
  ],
})
  .annotate(Tool.Title, "Request human VM takeover")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

const HippoEvidenceRecordTool = Tool.make("hippo_evidence_record", {
  description:
    "Persist structured verification proof (test checks, screenshot paths, log excerpt, PR URL) for a run.",
  parameters: Schema.Struct({
    runId: TrimmedNonEmptyString,
    summary: TrimmedNonEmptyString,
    passed: Schema.Boolean,
    checks: Schema.Array(VerificationCheckResult),
    screenshotPaths: Schema.optional(Schema.Array(Schema.String)),
    logExcerpt: Schema.optional(Schema.String),
    prUrl: Schema.optional(Schema.String),
  }),
  success: Schema.Struct({
    artifact: VerificationArtifact,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotRegistryService,
    ReviewerGuardService,
  ],
})
  .annotate(Tool.Title, "Record factory verification evidence")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, isHippoBotInvocation);

export const HippoBotToolkit = Toolkit.make(
  HippoWorkflowListTool,
  HippoWorkflowStartTool,
  HippoWorkflowSignalTool,
  HippoWorkflowStatusTool,
  HippoWorkflowProposeTool,
  HippoBotInvokeTool,
  HippoBotPanelTool,
  HippoVmStatusTool,
  HippoVmRequestTakeoverTool,
  HippoEvidenceRecordTool,
);

const dispatchWorkflowForBot = Effect.fn("HippoBotToolkit.dispatchWorkflowForBot")(
  function* (input: {
    readonly botId: string;
    readonly workflow: string;
    readonly title: string;
    readonly stage: FactoryStage;
    readonly idempotencyKey: string;
    readonly payload: Schema.Json;
  }) {
    const workflows = yield* Workflows.Workflows;
    const registry = yield* BotRegistryService;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const started = yield* workflows
      .start(input.workflow, input.payload, {
        idempotencyKey: input.idempotencyKey,
      })
      .pipe(Effect.option);

    if (Option.isSome(started)) {
      const runId = started.value.runId;
      yield* registry
        .recordRunSummary({
          runId,
          workflow: input.workflow,
          title: input.title,
          stage: input.stage,
          status: "running",
          botId: input.botId,
          evidenceCount: 0,
          startedAt: nowIso,
          updatedAt: nowIso,
        })
        .pipe(Effect.mapError((err) => mcpError(err.message)));
      return { status: "started" as const, runId };
    }

    // Fallback when a starter blueprint has not been toggled into workflowsDir yet.
    const fallbackRunId = `run-${input.idempotencyKey.slice(0, 18)}`;
    yield* registry
      .recordRunSummary({
        runId: fallbackRunId,
        workflow: input.workflow,
        title: input.title,
        stage: input.stage,
        status: "queued",
        botId: input.botId,
        evidenceCount: 0,
        startedAt: nowIso,
        updatedAt: nowIso,
      })
      .pipe(Effect.mapError((err) => mcpError(err.message)));
    return { status: "queued" as const, runId: fallbackRunId };
  },
);

export const HippoBotHandlers = {
  layer: McpToolAccess.toLayer(HippoBotToolkit, {
    hippo_workflow_list: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const bot = yield* requireCallerBot();
        const registry = yield* BotRegistryService;
        const blueprints = yield* registry
          .listBlueprints()
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const runs = yield* registry
          .listRunSummaries()
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const limit = input.limit ?? 50;
        return {
          botId: bot.id,
          blueprints,
          runs: runs.slice(0, limit),
        };
      }),
    ),

    hippo_workflow_start: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const bot = yield* requireCallerBot();
        if (!hasPermissionEntry(bot.permissions.canStartWorkflows, input.workflow)) {
          return yield* mcpDenied(
            `Bot '${bot.id}' does not have permission to start workflow '${input.workflow}'.`,
          );
        }

        const guard = yield* ReviewerGuardService;
        const actionKey = `workflow:start:${input.workflow}`;
        const decision = guard.evaluate(bot, actionKey);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }

        if (decision.action === "ask") {
          const approval = yield* guard
            .createApproval({
              kind: "guard",
              botId: bot.id,
              action: actionKey,
              target: input.workflow,
              summary: input.title ?? `Start workflow ${input.workflow}`,
              reason: decision.reason,
              ...(input.input !== undefined ? { payload: input.input } : {}),
            })
            .pipe(Effect.mapError((err) => mcpError(err.message)));
          return {
            status: "awaiting_approval" as const,
            approvalId: approval.id,
            reason: decision.reason,
          };
        }

        const random = yield* SecureRandom.SecureRandom;
        const idempotencyKey = input.idempotencyKey ?? (yield* random.uuidV4());
        const workflows = yield* Workflows.Workflows;
        const registry = yield* BotRegistryService;
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const { runId } = yield* workflows
          .start(input.workflow, input.input ?? {}, { idempotencyKey })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        yield* registry
          .recordRunSummary({
            runId,
            workflow: input.workflow,
            title: input.title ?? `${bot.name}: ${input.workflow}`,
            stage: input.stage ?? "build",
            status: "running",
            botId: bot.id,
            evidenceCount: 0,
            startedAt: nowIso,
            updatedAt: nowIso,
          })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        return {
          status: "started" as const,
          runId,
        };
      }),
    ),

    hippo_workflow_signal: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const bot = yield* requireCallerBot();
        const address =
          input.runId !== undefined && input.wait !== undefined
            ? { runId: input.runId, wait: input.wait }
            : input.workflow !== undefined && input.channel !== undefined
              ? { workflow: input.workflow, channel: input.channel }
              : undefined;
        if (address === undefined) {
          return yield* mcpInvalid("Provide either (runId and wait) or (workflow and channel).");
        }

        const targetLabel = input.workflow ?? input.runId ?? "workflow";
        const guard = yield* ReviewerGuardService;
        const actionKey = `workflow:signal:${targetLabel}`;
        const decision = guard.evaluate(bot, actionKey);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }
        if (decision.action === "ask") {
          const approval = yield* guard
            .createApproval({
              kind: "guard",
              botId: bot.id,
              ...(input.runId !== undefined ? { runId: input.runId } : {}),
              action: actionKey,
              target: targetLabel,
              summary: `Signal workflow ${targetLabel}`,
              reason: decision.reason,
              payload: input.value,
            })
            .pipe(Effect.mapError((err) => mcpError(err.message)));
          return {
            status: "awaiting_approval" as const,
            approvalId: approval.id,
            reason: decision.reason,
          };
        }

        const workflows = yield* Workflows.Workflows;
        const random = yield* SecureRandom.SecureRandom;
        const id = input.signalId ?? (yield* random.uuidV4());
        const delivery = yield* workflows
          .signal(address, input.value, { id, answeredBy: `bot:${bot.id}` })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        return {
          status: "signaled" as const,
          delivery,
        };
      }),
    ),

    hippo_workflow_status: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        yield* requireCallerBot();
        const registry = yield* BotRegistryService;
        const workflows = yield* Workflows.Workflows;
        const evidence = yield* registry
          .listEvidence(input.runId)
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const summaries = yield* registry
          .listRunSummaries()
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const summary = summaries.find((item) => item.runId === input.runId);
        const liveRun = yield* workflows.get(input.runId).pipe(Effect.option);

        if (summary === undefined && Option.isNone(liveRun)) {
          return yield* new OrchestratorMcpFailure({
            code: "run_not_found",
            message: `Workflow run '${input.runId}' not found.`,
          });
        }

        const workflowName = Option.isSome(liveRun)
          ? liveRun.value.run.workflow
          : summary?.workflow;
        const status = Option.isSome(liveRun)
          ? liveRun.value.run.status
          : (summary?.status ?? "unknown");
        return {
          runId: input.runId,
          ...(workflowName !== undefined ? { workflow: workflowName } : {}),
          status,
          evidenceCount: evidence.length,
          ...(summary !== undefined ? { summary } : {}),
        };
      }),
    ),

    hippo_workflow_propose: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const bot = yield* requireCallerBot();
        if (!bot.permissions.canProposeWorkflows) {
          return yield* mcpDenied(
            `Bot '${bot.id}' does not have permission to propose new workflows.`,
          );
        }
        const guard = yield* ReviewerGuardService;
        const actionKey = `workflow:propose:${input.name}`;
        const decision = guard.evaluate(bot, actionKey);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }

        const approval = yield* guard
          .createApproval({
            kind: "workflow-proposal",
            botId: bot.id,
            action: actionKey,
            target: input.name,
            summary: `Proposal: ${input.title}`,
            reason: input.description,
            payload: {
              name: input.name,
              title: input.title,
              description: input.description,
              stage: input.stage ?? "improve",
              code: input.code,
            },
          })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        return {
          status: "proposed" as const,
          approvalId: approval.id,
        };
      }),
    ),

    hippo_bot_invoke: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const callerBot = yield* requireCallerBot();
        if (!hasPermissionEntry(callerBot.permissions.canInvokeBots, input.targetBotId)) {
          return yield* mcpDenied(
            `Bot '${callerBot.id}' is not allowed to invoke '${input.targetBotId}'.`,
          );
        }

        const registry = yield* BotRegistryService;
        const targetOpt = yield* registry
          .getBot(input.targetBotId)
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        if (Option.isNone(targetOpt) || !targetOpt.value.enabled) {
          return yield* mcpDenied(
            `Target bot '${input.targetBotId}' does not exist or is disabled.`,
          );
        }
        const targetBot = targetOpt.value;
        const botTrigger = targetBot.triggers.find((trigger) => trigger.type === "bot");
        if (
          botTrigger?.type === "bot" &&
          botTrigger.allowedCallers !== undefined &&
          !botTrigger.allowedCallers.includes(callerBot.id) &&
          !botTrigger.allowedCallers.includes("*")
        ) {
          return yield* mcpDenied(
            `Target bot '${targetBot.id}' does not accept invocations from '${callerBot.id}'.`,
          );
        }

        const guard = yield* ReviewerGuardService;
        const actionKey = `bot:invoke:${targetBot.id}`;
        const decision = guard.evaluate(callerBot, actionKey);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }
        if (decision.action === "ask") {
          const approval = yield* guard
            .createApproval({
              kind: "guard",
              botId: callerBot.id,
              action: actionKey,
              target: targetBot.id,
              summary: `Invoke bot ${targetBot.name}`,
              reason: decision.reason,
              payload: {
                targetBotId: targetBot.id,
                ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
                ...(input.input !== undefined ? { input: input.input } : {}),
              },
            })
            .pipe(Effect.mapError((err) => mcpError(err.message)));
          return {
            status: "awaiting_approval" as const,
            targetBotId: targetBot.id,
            approvalId: approval.id,
            reason: decision.reason,
          };
        }

        const random = yield* SecureRandom.SecureRandom;
        const idempotencyKey = input.idempotencyKey ?? (yield* random.uuidV4());
        const workflowName = targetBot.workflowName ?? `hippo-bot-${targetBot.id}`;
        const dispatched = yield* dispatchWorkflowForBot({
          botId: targetBot.id,
          workflow: workflowName,
          title: input.prompt ?? `Invoked by ${callerBot.name}`,
          stage: "build",
          idempotencyKey,
          payload: {
            invokedBy: callerBot.id,
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.input !== undefined ? { input: input.input } : {}),
          },
        });

        return {
          status: dispatched.status,
          targetBotId: targetBot.id,
          runId: dispatched.runId,
        };
      }),
    ),

    hippo_bot_panel: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const callerBot = yield* requireCallerBot();
        const registry = yield* BotRegistryService;
        const guard = yield* ReviewerGuardService;
        const random = yield* SecureRandom.SecureRandom;

        const uniqueTargets = [...new Set(input.botIds)].slice(0, 6);
        const dispatches: Array<{
          readonly botId: string;
          readonly status: "started" | "queued" | "awaiting_approval";
          readonly runId?: string;
          readonly approvalId?: string;
        }> = [];

        for (const targetBotId of uniqueTargets) {
          if (!hasPermissionEntry(callerBot.permissions.canInvokeBots, targetBotId)) {
            return yield* mcpDenied(
              `Bot '${callerBot.id}' is not allowed to invoke '${targetBotId}' in panel.`,
            );
          }
          const targetOpt = yield* registry
            .getBot(targetBotId)
            .pipe(Effect.mapError((err) => mcpError(err.message)));
          if (Option.isNone(targetOpt) || !targetOpt.value.enabled) {
            return yield* mcpInvalid(`Panel bot '${targetBotId}' not found or disabled.`);
          }

          const targetBot = targetOpt.value;
          const actionKey = `bot:invoke:${targetBot.id}`;
          const decision = guard.evaluate(callerBot, actionKey);
          if (decision.action === "deny") {
            return yield* mcpDenied(decision.reason);
          }
          if (decision.action === "ask") {
            const approval = yield* guard
              .createApproval({
                kind: "guard",
                botId: callerBot.id,
                action: actionKey,
                target: targetBot.id,
                summary: `Panel consultation with ${targetBot.name}`,
                reason: decision.reason,
                payload: { topic: input.topic },
              })
              .pipe(Effect.mapError((err) => mcpError(err.message)));
            dispatches.push({
              botId: targetBot.id,
              status: "awaiting_approval",
              approvalId: approval.id,
            });
            continue;
          }

          const workflowName = targetBot.workflowName ?? `hippo-bot-${targetBot.id}`;
          const dispatched = yield* dispatchWorkflowForBot({
            botId: targetBot.id,
            workflow: workflowName,
            title: `Panel (${input.topic})`,
            stage: "review",
            idempotencyKey: yield* random.uuidV4(),
            payload: {
              panelTopic: input.topic,
              invokedBy: callerBot.id,
              ...(input.input !== undefined ? { input: input.input } : {}),
            },
          });
          dispatches.push({
            botId: targetBot.id,
            status: dispatched.status,
            runId: dispatched.runId,
          });
        }

        return { dispatches };
      }),
    ),

    hippo_vm_status: McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const callerBot = yield* requireCallerBot();
        const targetBotId = input.botId ?? callerBot.id;
        if (
          targetBotId !== callerBot.id &&
          !hasPermissionEntry(callerBot.permissions.canInvokeBots, targetBotId)
        ) {
          return yield* mcpDenied(
            `Bot '${callerBot.id}' cannot inspect VM status for '${targetBotId}'.`,
          );
        }

        const vmManager = yield* BotVmManager;
        const vm = yield* vmManager
          .getVm(targetBotId)
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const driverHealthy = yield* vmManager.checkDriverHealth();
        return {
          botId: targetBotId,
          driverHealthy,
          vm: Option.getOrNull(vm),
        };
      }),
    ),

    hippo_vm_request_human_takeover: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const callerBot = yield* requireCallerBot();
        const targetBotId = input.botId ?? callerBot.id;
        if (targetBotId !== callerBot.id) {
          return yield* mcpDenied(
            `Bot '${callerBot.id}' can only request takeover for its own VM.`,
          );
        }
        const guard = yield* ReviewerGuardService;
        const actionKey = `vm:takeover:${targetBotId}`;
        const decision = guard.evaluate(callerBot, actionKey);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }

        const vmManager = yield* BotVmManager;
        const vmOpt = yield* vmManager
          .getVm(targetBotId)
          .pipe(Effect.mapError((err) => mcpError(err.message)));
        const takeoverUrl = Option.isSome(vmOpt)
          ? (vmOpt.value.browserStreamUrl ?? vmOpt.value.endpointUrl)
          : undefined;

        const approval = yield* guard
          .createApproval({
            kind: "vm-takeover",
            botId: targetBotId,
            ...(input.runId !== undefined ? { runId: input.runId } : {}),
            action: actionKey,
            target: targetBotId,
            summary: `Human VM takeover requested by ${callerBot.name}`,
            reason: input.reason,
            ...(takeoverUrl !== undefined ? { takeoverUrl } : {}),
          })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        return {
          approvalId: approval.id,
          ...(takeoverUrl !== undefined ? { takeoverUrl } : {}),
        };
      }),
    ),

    hippo_evidence_record: McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const callerBot = yield* requireCallerBot();
        const guard = yield* ReviewerGuardService;
        const decision = guard.evaluate(callerBot, `evidence:record:${input.runId}`);
        if (decision.action === "deny") {
          return yield* mcpDenied(decision.reason);
        }

        const registry = yield* BotRegistryService;
        const artifact = yield* registry
          .recordEvidence({
            runId: input.runId,
            botId: callerBot.id,
            summary: input.summary,
            passed: input.passed,
            checks: input.checks.map((check) => ({
              name: check.name,
              passed: check.passed,
              ...(check.detail !== undefined ? { detail: check.detail } : {}),
            })),
            ...(input.screenshotPaths !== undefined
              ? { screenshotPaths: input.screenshotPaths }
              : {}),
            ...(input.logExcerpt !== undefined ? { logExcerpt: input.logExcerpt } : {}),
            ...(input.prUrl !== undefined ? { prUrl: input.prUrl } : {}),
          })
          .pipe(Effect.mapError((err) => mcpError(err.message)));

        return { artifact };
      }),
    ),
  }),
};
