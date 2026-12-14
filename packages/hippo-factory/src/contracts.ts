import * as Schema from "effect/Schema";

export const BotVmMode = Schema.Literals(["dedicated", "ephemeral", "shared", "host"]);
export type BotVmMode = typeof BotVmMode.Type;

export const TrustLevel = Schema.Literals([
  "observe",
  "draft_verify",
  "ready_babysit",
  "auto_merge",
]);
export type TrustLevel = typeof TrustLevel.Type;

export const GuardAction = Schema.Literals(["allow", "ask", "deny"]);
export type GuardAction = typeof GuardAction.Type;

export const BotEgressPolicy = Schema.Literals(["open", "allowlist", "none"]);
export type BotEgressPolicy = typeof BotEgressPolicy.Type;

export const WebhookAuthScheme = Schema.Literals(["hmac", "token", "standard-webhooks"]);
export type WebhookAuthScheme = typeof WebhookAuthScheme.Type;

export const BotScheduleTrigger = Schema.Struct({
  type: Schema.Literal("schedule"),
  cadence: Schema.Literals(["daily", "every"]),
  value: Schema.String,
  weekdays: Schema.optional(Schema.Array(Schema.Int)),
});
export type BotScheduleTrigger = typeof BotScheduleTrigger.Type;

export const BotWebhookTrigger = Schema.Struct({
  type: Schema.Literal("webhook"),
  name: Schema.String,
  authScheme: Schema.optional(WebhookAuthScheme),
});
export type BotWebhookTrigger = typeof BotWebhookTrigger.Type;

export const BotIssuesTrigger = Schema.Struct({
  type: Schema.Literal("issues"),
  project: Schema.String,
  labels: Schema.optional(Schema.Array(Schema.String)),
  query: Schema.optional(Schema.String),
});
export type BotIssuesTrigger = typeof BotIssuesTrigger.Type;

export const BotPullRequestsTrigger = Schema.Struct({
  type: Schema.Literal("pullRequests"),
  project: Schema.String,
  query: Schema.optional(Schema.String),
});
export type BotPullRequestsTrigger = typeof BotPullRequestsTrigger.Type;

export const BotManualTrigger = Schema.Struct({
  type: Schema.Literal("manual"),
});
export type BotManualTrigger = typeof BotManualTrigger.Type;

export const BotDelegatedTrigger = Schema.Struct({
  type: Schema.Literal("bot"),
  allowedCallers: Schema.optional(Schema.Array(Schema.String)),
});
export type BotDelegatedTrigger = typeof BotDelegatedTrigger.Type;

export const BotTriggerSchema = Schema.Union([
  BotScheduleTrigger,
  BotWebhookTrigger,
  BotIssuesTrigger,
  BotPullRequestsTrigger,
  BotManualTrigger,
  BotDelegatedTrigger,
]);
export type BotTrigger = typeof BotTriggerSchema.Type;

export const BotModelRouting = Schema.Struct({
  default: Schema.String,
  planner: Schema.optional(Schema.String),
  coder: Schema.optional(Schema.String),
  verifier: Schema.optional(Schema.String),
  reviewer: Schema.optional(Schema.String),
});
export type BotModelRouting = typeof BotModelRouting.Type;

export const BotVmConfig = Schema.Struct({
  mode: BotVmMode,
  image: Schema.optional(Schema.String),
  runtime: Schema.optional(Schema.String),
  cpus: Schema.optional(Schema.Number),
  memoryMb: Schema.optional(Schema.Int),
  idleStopMinutes: Schema.optional(Schema.Int),
  persistBrowserProfile: Schema.Boolean,
  egressPolicy: BotEgressPolicy,
});
export type BotVmConfig = typeof BotVmConfig.Type;

export const BotPermissions = Schema.Struct({
  canStartWorkflows: Schema.Array(Schema.String),
  canProposeWorkflows: Schema.Boolean,
  canInvokeBots: Schema.Array(Schema.String),
  canManageOwnVm: Schema.Boolean,
  maxConcurrentRuns: Schema.Int,
  maxRetriesPerTask: Schema.Int,
});
export type BotPermissions = typeof BotPermissions.Type;

export const BotGuardRule = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String,
  action: GuardAction,
  reviewerPrompt: Schema.optional(Schema.String),
  reason: Schema.String,
});
export type BotGuardRule = typeof BotGuardRule.Type;

export const BotSpec = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  avatar: Schema.optional(Schema.String),
  systemPrompt: Schema.String,
  skills: Schema.Array(Schema.String),
  modelRouting: BotModelRouting,
  vm: BotVmConfig,
  trustLevel: TrustLevel,
  permissions: BotPermissions,
  guardRules: Schema.Array(BotGuardRule),
  triggers: Schema.Array(BotTriggerSchema),
  workflowName: Schema.optional(Schema.String),
  defaultProject: Schema.optional(Schema.String),
});
export type BotSpec = typeof BotSpec.Type;

export const BotVmDriverKind = Schema.Literals(["docker", "ssh"]);
export type BotVmDriverKind = typeof BotVmDriverKind.Type;

export const BotVmStatus = Schema.Literals([
  "creating",
  "running",
  "stopped",
  "destroying",
  "error",
]);
export type BotVmStatus = typeof BotVmStatus.Type;

export const BotVmRecord = Schema.Struct({
  vmId: Schema.String,
  botId: Schema.String,
  mode: BotVmMode,
  driver: BotVmDriverKind,
  status: BotVmStatus,
  containerId: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  volumeName: Schema.optional(Schema.String),
  endpointUrl: Schema.optional(Schema.String),
  browserStreamUrl: Schema.optional(Schema.String),
  lastActivityAt: Schema.String,
  idleDeadlineAt: Schema.optional(Schema.String),
  runKey: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type BotVmRecord = typeof BotVmRecord.Type;

export const GuardDecision = Schema.Struct({
  action: GuardAction,
  matchedRuleId: Schema.optional(Schema.String),
  reason: Schema.String,
  approvalId: Schema.optional(Schema.String),
});
export type GuardDecision = typeof GuardDecision.Type;

export const PendingApprovalStatus = Schema.Literals(["pending", "approved", "denied", "expired"]);
export type PendingApprovalStatus = typeof PendingApprovalStatus.Type;

export const PendingApprovalKind = Schema.Literals([
  "guard",
  "workflow-proposal",
  "vm-takeover",
  "workflow-ask",
]);
export type PendingApprovalKind = typeof PendingApprovalKind.Type;

export const PendingApproval = Schema.Struct({
  id: Schema.String,
  kind: PendingApprovalKind,
  botId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  action: Schema.String,
  target: Schema.String,
  summary: Schema.String,
  reason: Schema.String,
  status: PendingApprovalStatus,
  takeoverUrl: Schema.optional(Schema.String),
  createdAt: Schema.String,
  resolvedAt: Schema.optional(Schema.String),
  resolutionNote: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Json),
});
export type PendingApproval = typeof PendingApproval.Type;

export const ResolveApprovalInput = Schema.Struct({
  decision: Schema.Literals(["approved", "denied"]),
  note: Schema.optional(Schema.String),
});
export type ResolveApprovalInput = typeof ResolveApprovalInput.Type;

export const VerificationCheckResult = Schema.Struct({
  name: Schema.String,
  passed: Schema.Boolean,
  detail: Schema.optional(Schema.String),
});
export type VerificationCheckResult = typeof VerificationCheckResult.Type;

export const VerificationArtifact = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  botId: Schema.optional(Schema.String),
  summary: Schema.String,
  passed: Schema.Boolean,
  checks: Schema.Array(VerificationCheckResult),
  screenshotPaths: Schema.Array(Schema.String),
  logExcerpt: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.String),
  createdAt: Schema.String,
});
export type VerificationArtifact = typeof VerificationArtifact.Type;

export const FactoryStage = Schema.Literals([
  "intake",
  "spec",
  "build",
  "verify",
  "review",
  "ship",
]);
export type FactoryStage = typeof FactoryStage.Type;

export const FactoryRunSummary = Schema.Struct({
  runId: Schema.String,
  workflow: Schema.String,
  title: Schema.String,
  stage: FactoryStage,
  status: Schema.String,
  botId: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.String),
  evidenceCount: Schema.Int,
  startedAt: Schema.String,
  updatedAt: Schema.String,
  endedAt: Schema.optional(Schema.String),
});
export type FactoryRunSummary = typeof FactoryRunSummary.Type;

export const FactoryBlueprintSummary = Schema.Struct({
  name: Schema.String,
  fileName: Schema.String,
  title: Schema.String,
  description: Schema.String,
  stage: FactoryStage,
  enabled: Schema.Boolean,
  trustLevel: TrustLevel,
  webhookUrls: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      url: Schema.String,
    }),
  ),
});
export type FactoryBlueprintSummary = typeof FactoryBlueprintSummary.Type;

export const BlueprintToggleInput = Schema.Struct({
  enabled: Schema.Boolean,
  trustLevel: Schema.optional(TrustLevel),
});
export type BlueprintToggleInput = typeof BlueprintToggleInput.Type;

export const BotRunTriggerInput = Schema.Struct({
  prompt: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Json),
});
export type BotRunTriggerInput = typeof BotRunTriggerInput.Type;

export const HostConnectInfo = Schema.Struct({
  publicUrl: Schema.String,
  pairingToken: Schema.optional(Schema.String),
  pairingUrl: Schema.optional(Schema.String),
  clientCommandSh: Schema.String,
  clientCommandPs1: Schema.String,
  workerCommandSh: Schema.String,
  expiresAt: Schema.optional(Schema.String),
});
export type HostConnectInfo = typeof HostConnectInfo.Type;

export const HippoBotWithVm = Schema.Struct({
  bot: BotSpec,
  vm: Schema.NullOr(BotVmRecord),
});
export type HippoBotWithVm = typeof HippoBotWithVm.Type;

export const HippoHealthStatus = Schema.Struct({
  ok: Schema.Boolean,
  app: Schema.String,
  version: Schema.String,
  upstreamVersion: Schema.String,
  publicUrl: Schema.optional(Schema.String),
});
export type HippoHealthStatus = typeof HippoHealthStatus.Type;
