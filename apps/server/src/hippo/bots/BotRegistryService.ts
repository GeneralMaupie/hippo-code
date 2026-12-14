import {
  type BlueprintToggleInput,
  BotSpec,
  type FactoryBlueprintSummary,
  FactoryRunSummary,
  type FactoryStage,
  type TrustLevel,
  VerificationArtifact,
} from "@hippo/factory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as YAML from "yaml";

import { ServerConfig } from "../../config.ts";
import { readPublicWebhookBaseUrl, resolvePublicWebhookUrl } from "../publicUrl.ts";

const SAFE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const BlueprintOverrideSchema = Schema.Struct({
  enabled: Schema.Boolean,
  trustLevel: Schema.optional(
    Schema.Literals(["observe", "draft_verify", "ready_babysit", "auto_merge"]),
  ),
});
const BlueprintOverridesMapSchema = Schema.Record(Schema.String, BlueprintOverrideSchema);

const VerificationArtifactJson = Schema.fromJsonString(VerificationArtifact);
const FactoryRunSummaryJson = Schema.fromJsonString(FactoryRunSummary);
const BlueprintOverridesJson = Schema.fromJsonString(BlueprintOverridesMapSchema);

const decodeBotSpecUnknown = Schema.decodeUnknownEffect(BotSpec);
const encodeBotSpecSync = Schema.encodeSync(BotSpec);
const decodeVerificationArtifactUnknown = Schema.decodeUnknownEffect(VerificationArtifact);
const decodeVerificationArtifactJson = Schema.decodeUnknownEffect(VerificationArtifactJson);
const encodeVerificationArtifactJson = Schema.encodeEffect(VerificationArtifactJson);
const decodeFactoryRunSummaryUnknown = Schema.decodeUnknownEffect(FactoryRunSummary);
const decodeFactoryRunSummaryJson = Schema.decodeUnknownEffect(FactoryRunSummaryJson);
const encodeFactoryRunSummaryJson = Schema.encodeEffect(FactoryRunSummaryJson);
const decodeBlueprintOverridesJson = Schema.decodeUnknownEffect(BlueprintOverridesJson);
const encodeBlueprintOverridesJson = Schema.encodeEffect(BlueprintOverridesJson);

export class BotRegistryError extends Schema.TaggedError<BotRegistryError>()("BotRegistryError", {
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const isBotRegistryError = Schema.is(BotRegistryError);

interface BlueprintSeedMeta {
  readonly name: string;
  readonly fileName: string;
  readonly title: string;
  readonly description: string;
  readonly stage: FactoryStage;
  readonly defaultEnabled: boolean;
  readonly defaultTrustLevel: TrustLevel;
  readonly webhookNames: ReadonlyArray<string>;
}

const STARTER_BLUEPRINTS: ReadonlyArray<BlueprintSeedMeta> = [
  {
    name: "hippo-benny-triage",
    fileName: "01-benny-triage.ts",
    title: "Benny Intake & Bug Triage",
    description:
      "Deduplicates Slack, Linear, and GitHub issue reports, investigates root causes in a read-only VM, and routes work.",
    stage: "intake",
    defaultEnabled: false,
    defaultTrustLevel: "observe",
    webhookNames: ["slack-bug", "linear"],
  },
  {
    name: "hippo-outer-loop-spec",
    fileName: "02-outer-loop-spec.ts",
    title: "Outer-Loop Spec & Validation Contract",
    description:
      "Gathers messy repo/issue context outside the coder window and produces a spec + pre-code validation contract.",
    stage: "spec",
    defaultEnabled: false,
    defaultTrustLevel: "observe",
    webhookNames: ["spec-request"],
  },
  {
    name: "hippo-inner-loop-build",
    fileName: "03-inner-loop-build.ts",
    title: "Inner-Loop poteto-mode Builder",
    description:
      "Runs bounded worktree implementation in a Bot VM using pstack poteto-mode, checks, and Draft PR creation.",
    stage: "build",
    defaultEnabled: false,
    defaultTrustLevel: "draft_verify",
    webhookNames: [],
  },
  {
    name: "hippo-live-verify",
    fileName: "04-live-verify.ts",
    title: "Live-Product Ephemeral Verifier",
    description:
      "Boots the app in a fresh ephemeral VM, drives Chromium against the feature map, and persists proof artifacts.",
    stage: "verify",
    defaultEnabled: false,
    defaultTrustLevel: "draft_verify",
    webhookNames: [],
  },
  {
    name: "hippo-adversarial-review-babysit",
    fileName: "05-adversarial-review-babysit.ts",
    title: "Cross-Model Reviewer & CI Babysitter",
    description:
      "Runs adversarial cross-model interrogate review, watches CI, bounds retries with 30-day cooldown, and enforces Trust Ladder.",
    stage: "review",
    defaultEnabled: false,
    defaultTrustLevel: "ready_babysit",
    webhookNames: [],
  },
  {
    name: "hippo-factory-self-improve",
    fileName: "06-factory-self-improve.ts",
    title: "Weekly Self-Improve (/correct)",
    description:
      "Mines rejected PRs and failed runs weekly to propose mechanical lint, type, and skill guardrails.",
    stage: "ship",
    defaultEnabled: false,
    defaultTrustLevel: "draft_verify",
    webhookNames: [],
  },
];

export const STARTER_BOT_SPECS: ReadonlyArray<BotSpec> = [
  {
    id: "benny-triage",
    name: "Benny Triage",
    role: "Intake & Bug Triage",
    description:
      "Reproduces incoming Slack, Linear, and issue bug reports in a read-only browser VM and routes verified work.",
    enabled: true,
    avatar: "triage",
    systemPrompt:
      "You are Benny, the Hippo Software Factory read-only intake and bug triage investigator. Reproduce bugs against main first and never mutate git history.",
    skills: ["poteto-mode", "pstack:how", "pstack:why"],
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
    trustLevel: "observe",
    permissions: {
      canStartWorkflows: ["hippo-outer-loop-spec", "hippo-inner-loop-build"],
      canProposeWorkflows: false,
      canInvokeBots: ["outer-loop-architect", "inner-loop-builder"],
      canManageOwnVm: true,
      maxConcurrentRuns: 4,
      maxRetriesPerTask: 2,
    },
    guardRules: [
      {
        id: "deny-repo-writes",
        pattern: "shell:git (commit|push|reset --hard)*",
        action: "deny",
        reason: "Benny Triage is strictly read-only and must never mutate git history.",
      },
      {
        id: "deny-merge",
        pattern: "workflow:merge*",
        action: "deny",
        reason: "Triage bots cannot merge pull requests.",
      },
      {
        id: "ask-vm-takeover",
        pattern: "vm:takeover*",
        action: "ask",
        reason: "Interactive browser takeover requires operator approval.",
      },
    ],
    triggers: [
      { type: "webhook", name: "slack-bug", authScheme: "standard-webhooks" },
      { type: "webhook", name: "linear", authScheme: "hmac" },
      { type: "manual" },
    ],
    workflowName: "hippo-benny-triage",
  },
  {
    id: "outer-loop-architect",
    name: "Outer-Loop Architect",
    role: "Context Gathering & Spec",
    description:
      "Researches issues, codebase, and history outside the coder context window to produce a spec and validation contract.",
    enabled: true,
    avatar: "architect",
    systemPrompt:
      "You are the Outer-Loop Architect. Gather messy context outside the builder window and produce a concise spec and validation contract.",
    skills: ["poteto-mode", "pstack:architect", "pstack:why"],
    modelRouting: {
      default: "claude:claude-opus-4-5",
      planner: "claude:claude-opus-4-5",
      reviewer: "codex:gpt-5",
    },
    vm: {
      mode: "dedicated",
      cpus: 2,
      memoryMb: 2048,
      idleStopMinutes: 15,
      persistBrowserProfile: false,
      egressPolicy: "open",
    },
    trustLevel: "observe",
    permissions: {
      canStartWorkflows: ["hippo-inner-loop-build"],
      canProposeWorkflows: true,
      canInvokeBots: ["inner-loop-builder"],
      canManageOwnVm: true,
      maxConcurrentRuns: 2,
      maxRetriesPerTask: 2,
    },
    guardRules: [
      {
        id: "ask-propose-workflow",
        pattern: "workflow:propose*",
        action: "ask",
        reason: "New workflow proposals require human review before activation.",
      },
    ],
    triggers: [{ type: "webhook", name: "spec-request", authScheme: "token" }, { type: "manual" }],
    workflowName: "hippo-outer-loop-spec",
  },
  {
    id: "inner-loop-builder",
    name: "Inner-Loop Builder",
    role: "Worktree Implementation & Checks",
    description:
      "Executes focused clean specs inside an isolated worktree and Bot VM using poteto-mode and opens Draft PRs.",
    enabled: true,
    avatar: "builder",
    systemPrompt:
      "You are the Inner-Loop Builder. Implement the approved spec inside a fresh worktree with atomic commits and deterministic checks.",
    skills: ["poteto-mode", "pstack:tdd", "pstack:unslop"],
    modelRouting: {
      default: "claude:claude-sonnet-4-5",
      coder: "claude:claude-sonnet-4-5",
      reviewer: "codex:gpt-5",
    },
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
      maxRetriesPerTask: 3,
    },
    guardRules: [
      {
        id: "deny-force-push",
        pattern: "shell:git push --force*",
        action: "deny",
        reason: "Force pushing is prohibited.",
      },
      {
        id: "ask-merge",
        pattern: "workflow:merge*",
        action: "ask",
        reason: "Builder bots never merge without approval.",
      },
    ],
    triggers: [
      { type: "bot", allowedCallers: ["benny-triage", "outer-loop-architect"] },
      { type: "manual" },
    ],
    workflowName: "hippo-inner-loop-build",
  },
  {
    id: "live-verifier",
    name: "Live Verifier",
    role: "Ephemeral Live-Product QA",
    description:
      "Boots the product in a fresh ephemeral VM, drives headless Chromium against the validation contract, and records evidence.",
    enabled: true,
    avatar: "verifier",
    systemPrompt:
      "You are the Live Verifier. Run the actual application in an ephemeral sandbox, verify every assertion, and save proof before teardown.",
    skills: ["poteto-mode", "pstack:create-verification-skill"],
    modelRouting: {
      default: "claude:claude-sonnet-4-5",
      verifier: "claude:claude-sonnet-4-5",
    },
    vm: {
      mode: "ephemeral",
      cpus: 4,
      memoryMb: 4096,
      idleStopMinutes: 15,
      persistBrowserProfile: false,
      egressPolicy: "open",
    },
    trustLevel: "draft_verify",
    permissions: {
      canStartWorkflows: ["hippo-adversarial-review-babysit", "hippo-inner-loop-build"],
      canProposeWorkflows: false,
      canInvokeBots: ["adversarial-reviewer", "inner-loop-builder"],
      canManageOwnVm: true,
      maxConcurrentRuns: 2,
      maxRetriesPerTask: 2,
    },
    guardRules: [
      {
        id: "allow-evidence",
        pattern: "evidence:record*",
        action: "allow",
        reason: "Verifiers always persist proof artifacts.",
      },
      {
        id: "ask-takeover",
        pattern: "vm:takeover*",
        action: "ask",
        reason: "Interactive VM takeover requires operator confirmation.",
      },
    ],
    triggers: [{ type: "bot", allowedCallers: ["inner-loop-builder"] }, { type: "manual" }],
    workflowName: "hippo-live-verify",
  },
  {
    id: "adversarial-reviewer",
    name: "Adversarial Reviewer",
    role: "Cross-Model Interrogate & CI Babysitter",
    description:
      "Reviews diffs with a distinct model provider, waits on CI, bounds fix retries, and gates merges via the Trust Ladder.",
    enabled: true,
    avatar: "reviewer",
    systemPrompt:
      "You are the Adversarial Reviewer. Critique diffs from a distinct model perspective and keep only evidence-backed findings.",
    skills: ["poteto-mode", "pstack:interrogate", "pstack:no-comments"],
    modelRouting: {
      default: "codex:gpt-5",
      reviewer: "claude:claude-opus-4-5",
    },
    vm: {
      mode: "dedicated",
      cpus: 2,
      memoryMb: 2048,
      idleStopMinutes: 15,
      persistBrowserProfile: false,
      egressPolicy: "open",
    },
    trustLevel: "ready_babysit",
    permissions: {
      canStartWorkflows: ["hippo-inner-loop-build"],
      canProposeWorkflows: false,
      canInvokeBots: ["inner-loop-builder", "live-verifier"],
      canManageOwnVm: true,
      maxConcurrentRuns: 2,
      maxRetriesPerTask: 4,
    },
    guardRules: [
      {
        id: "ask-merge",
        pattern: "workflow:merge*",
        action: "ask",
        reviewerPrompt: "Verify CI is green, live verification passed, and paths are safe.",
        reason: "Merging requires explicit Trust Ladder verification or human sign-off.",
      },
    ],
    triggers: [{ type: "bot", allowedCallers: ["live-verifier"] }, { type: "manual" }],
    workflowName: "hippo-adversarial-review-babysit",
  },
  {
    id: "factory-improver",
    name: "Factory Self-Improver",
    role: "Weekly Guardrail & Skill Updater",
    description:
      "Mines rejected PRs and repeated review comments weekly to propose mechanical lint, type, and skill improvements.",
    enabled: false,
    avatar: "improver",
    systemPrompt:
      "You are the Factory Self-Improver. Convert repeated agent failures into deterministic lint rules, types, or tested skill updates.",
    skills: ["poteto-mode", "pstack:correct", "pstack:maintain-verification-skill"],
    modelRouting: {
      default: "claude:claude-opus-4-5",
      planner: "claude:claude-opus-4-5",
      reviewer: "codex:gpt-5",
    },
    vm: {
      mode: "dedicated",
      cpus: 2,
      memoryMb: 2048,
      idleStopMinutes: 15,
      persistBrowserProfile: false,
      egressPolicy: "open",
    },
    trustLevel: "draft_verify",
    permissions: {
      canStartWorkflows: ["hippo-inner-loop-build"],
      canProposeWorkflows: true,
      canInvokeBots: ["inner-loop-builder"],
      canManageOwnVm: true,
      maxConcurrentRuns: 1,
      maxRetriesPerTask: 2,
    },
    guardRules: [
      {
        id: "ask-propose-workflow",
        pattern: "workflow:propose*",
        action: "ask",
        reason: "Self-improvement proposals require human approval.",
      },
    ],
    triggers: [
      { type: "schedule", cadence: "daily", value: "06:00", weekdays: [1] },
      { type: "manual" },
    ],
    workflowName: "hippo-factory-self-improve",
  },
];

export interface RecordEvidenceInput {
  readonly id?: string;
  readonly runId: string;
  readonly botId?: string;
  readonly summary: string;
  readonly passed: boolean;
  readonly checks: ReadonlyArray<{
    readonly name: string;
    readonly passed: boolean;
    readonly detail?: string;
  }>;
  readonly screenshotPaths?: ReadonlyArray<string>;
  readonly logExcerpt?: string;
  readonly prUrl?: string;
  readonly createdAt?: string;
}

export interface BotRegistryShape {
  readonly seedDefaults: () => Effect.Effect<void, BotRegistryError>;
  readonly listBots: () => Effect.Effect<ReadonlyArray<BotSpec>, BotRegistryError>;
  readonly getBot: (botId: string) => Effect.Effect<Option.Option<BotSpec>, BotRegistryError>;
  readonly upsertBot: (spec: BotSpec) => Effect.Effect<BotSpec, BotRegistryError>;
  readonly deleteBot: (botId: string) => Effect.Effect<boolean, BotRegistryError>;
  readonly findBotByWebhookName: (
    webhookName: string,
  ) => Effect.Effect<Option.Option<BotSpec>, BotRegistryError>;
  readonly recordEvidence: (
    input: RecordEvidenceInput,
  ) => Effect.Effect<VerificationArtifact, BotRegistryError>;
  readonly listEvidence: (
    runId: string,
  ) => Effect.Effect<ReadonlyArray<VerificationArtifact>, BotRegistryError>;
  readonly recordRunSummary: (
    summary: FactoryRunSummary,
  ) => Effect.Effect<FactoryRunSummary, BotRegistryError>;
  readonly listRunSummaries: () => Effect.Effect<
    ReadonlyArray<FactoryRunSummary>,
    BotRegistryError
  >;
  readonly listBlueprints: () => Effect.Effect<
    ReadonlyArray<FactoryBlueprintSummary>,
    BotRegistryError
  >;
  readonly toggleBlueprint: (
    name: string,
    input: BlueprintToggleInput,
  ) => Effect.Effect<FactoryBlueprintSummary, BotRegistryError>;
}

export class BotRegistryService extends Context.Service<BotRegistryService, BotRegistryShape>()(
  "t3/hippo/bots/BotRegistryService",
) {
  static readonly layer = Layer.effect(
    BotRegistryService,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;

      const botsDir = path.join(config.baseDir, "hippo", "bots");
      const hippoStateDir = path.join(config.stateDir, "hippo");
      const evidenceRootDir = path.join(hippoStateDir, "evidence");
      const runsDir = path.join(hippoStateDir, "runs");
      const blueprintsStatePath = path.join(hippoStateDir, "blueprints.json");

      const assertSafeId = (id: string, label: string): Effect.Effect<string, BotRegistryError> => {
        const trimmed = id.trim();
        if (!SAFE_ID_PATTERN.test(trimmed) || trimmed.includes("..")) {
          return Effect.fail(
            new BotRegistryError({
              operation: "validateId",
              message: `Invalid ${label}: ${id}`,
            }),
          );
        }
        return Effect.succeed(trimmed);
      };

      const wrapError =
        (operation: string, message: string) =>
        (cause: unknown): BotRegistryError =>
          isBotRegistryError(cause)
            ? cause
            : new BotRegistryError({
                operation,
                message,
                cause,
              });

      const ensureDir = Effect.fn("BotRegistryService.ensureDir")(function* (dir: string) {
        yield* fs
          .makeDirectory(dir, { recursive: true })
          .pipe(Effect.mapError(wrapError("ensureDir", `Failed to ensure directory ${dir}.`)));
      });

      const parseBotYaml = Effect.fn("BotRegistryService.parseBotYaml")(function* (
        rawYaml: string,
        sourceLabel: string,
      ) {
        const parsed = yield* Effect.try({
          try: () => YAML.parse(rawYaml) as unknown,
          catch: (cause) =>
            new BotRegistryError({
              operation: "parseYaml",
              message: `Invalid YAML in ${sourceLabel}.`,
              cause,
            }),
        });
        return yield* decodeBotSpecUnknown(parsed).pipe(
          Effect.mapError(wrapError("decodeBotSpec", `Invalid BotSpec schema in ${sourceLabel}.`)),
        );
      });

      const findRepoHippoDir = Effect.fn("BotRegistryService.findRepoHippoDir")(function* (
        subdir: string,
      ) {
        const subdirs = subdir === "blueprints" ? ["blueprints", "workflows"] : [subdir];
        const candidates = subdirs.flatMap((name) => [
          path.join(config.cwd, "hippo", name),
          path.resolve(import.meta.dirname, "..", "..", "..", "..", "..", "hippo", name),
          path.join("/opt/hippo/hippo", name),
        ]);
        for (const candidate of candidates) {
          const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
          if (exists) {
            return Option.some(candidate);
          }
        }
        return Option.none<string>();
      });

      const seedDefaults = Effect.fn("BotRegistryService.seedDefaults")(function* () {
        yield* ensureDir(botsDir);
        const repoBotsDir = yield* findRepoHippoDir("bots");

        if (Option.isSome(repoBotsDir)) {
          const entries = yield* fs
            .readDirectory(repoBotsDir.value)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          for (const entry of entries) {
            if (!entry.endsWith(".yaml") && !entry.endsWith(".yml")) {
              continue;
            }
            const sourcePath = path.join(repoBotsDir.value, entry);
            const rawContent = yield* fs
              .readFileString(sourcePath)
              .pipe(Effect.mapError(wrapError("seedDefaults", `Failed to read ${sourcePath}.`)));
            const decoded = yield* parseBotYaml(rawContent, sourcePath);
            const safeId = yield* assertSafeId(decoded.id, "botId");
            const targetPath = path.join(botsDir, `${safeId}.yaml`);
            const alreadyExists = yield* fs
              .exists(targetPath)
              .pipe(Effect.orElseSucceed(() => false));
            if (!alreadyExists) {
              yield* fs
                .writeFileString(targetPath, rawContent)
                .pipe(Effect.mapError(wrapError("seedDefaults", `Failed to write ${targetPath}.`)));
            }
          }
        }

        for (const starter of STARTER_BOT_SPECS) {
          const safeId = yield* assertSafeId(starter.id, "botId");
          const targetPath = path.join(botsDir, `${safeId}.yaml`);
          const alreadyExists = yield* fs
            .exists(targetPath)
            .pipe(Effect.orElseSucceed(() => false));
          if (!alreadyExists) {
            const serialized = YAML.stringify(encodeBotSpecSync(starter));
            yield* fs
              .writeFileString(targetPath, serialized)
              .pipe(Effect.mapError(wrapError("seedDefaults", `Failed to write ${targetPath}.`)));
          }
        }
      });

      const listBots = Effect.fn("BotRegistryService.listBots")(function* () {
        yield* ensureDir(botsDir);
        const entries = yield* fs
          .readDirectory(botsDir)
          .pipe(Effect.mapError(wrapError("listBots", `Failed to read ${botsDir}.`)));

        const bots: Array<BotSpec> = [];
        for (const entry of entries.toSorted()) {
          if (!entry.endsWith(".yaml") && !entry.endsWith(".yml")) {
            continue;
          }
          const fullPath = path.join(botsDir, entry);
          const content = yield* fs
            .readFileString(fullPath)
            .pipe(Effect.mapError(wrapError("listBots", `Failed to read ${fullPath}.`)));
          const spec = yield* parseBotYaml(content, fullPath);
          bots.push(spec);
        }
        return bots;
      });

      const getBot = Effect.fn("BotRegistryService.getBot")(function* (botId: string) {
        const safeId = yield* assertSafeId(botId, "botId");
        const yamlPath = path.join(botsDir, `${safeId}.yaml`);
        if (yield* fs.exists(yamlPath).pipe(Effect.orElseSucceed(() => false))) {
          const content = yield* fs
            .readFileString(yamlPath)
            .pipe(Effect.mapError(wrapError("getBot", `Failed to read ${yamlPath}.`)));
          return Option.some(yield* parseBotYaml(content, yamlPath));
        }
        const ymlPath = path.join(botsDir, `${safeId}.yml`);
        if (yield* fs.exists(ymlPath).pipe(Effect.orElseSucceed(() => false))) {
          const content = yield* fs
            .readFileString(ymlPath)
            .pipe(Effect.mapError(wrapError("getBot", `Failed to read ${ymlPath}.`)));
          return Option.some(yield* parseBotYaml(content, ymlPath));
        }
        return Option.none<BotSpec>();
      });

      const upsertBot = Effect.fn("BotRegistryService.upsertBot")(function* (spec: BotSpec) {
        const validated = yield* decodeBotSpecUnknown(spec).pipe(
          Effect.mapError(wrapError("upsertBot", "Invalid BotSpec payload.")),
        );
        const safeId = yield* assertSafeId(validated.id, "botId");
        yield* ensureDir(botsDir);
        const targetPath = path.join(botsDir, `${safeId}.yaml`);
        const serialized = YAML.stringify(encodeBotSpecSync(validated));
        yield* fs
          .writeFileString(targetPath, serialized)
          .pipe(Effect.mapError(wrapError("upsertBot", `Failed to persist ${targetPath}.`)));
        return validated;
      });

      const deleteBot = Effect.fn("BotRegistryService.deleteBot")(function* (botId: string) {
        const safeId = yield* assertSafeId(botId, "botId");
        const targetPath = path.join(botsDir, `${safeId}.yaml`);
        const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return false;
        }
        yield* fs
          .remove(targetPath)
          .pipe(Effect.mapError(wrapError("deleteBot", `Failed to remove ${targetPath}.`)));
        return true;
      });

      const findBotByWebhookName = Effect.fn("BotRegistryService.findBotByWebhookName")(function* (
        webhookName: string,
      ) {
        const bots = yield* listBots();
        const found = bots.find(
          (bot) =>
            bot.enabled &&
            bot.triggers.some(
              (trigger) => trigger.type === "webhook" && trigger.name === webhookName,
            ),
        );
        return found ? Option.some(found) : Option.none<BotSpec>();
      });

      const recordEvidence = Effect.fn("BotRegistryService.recordEvidence")(function* (
        input: RecordEvidenceInput,
      ) {
        const safeRunId = yield* assertSafeId(input.runId, "runId");
        const artifactId = input.id
          ? yield* assertSafeId(input.id, "evidenceId")
          : `ev-${yield* random.uuidV4()}`;
        const createdAt =
          input.createdAt ?? (yield* DateTime.now.pipe(Effect.map(DateTime.formatIso)));
        const candidate = {
          id: artifactId,
          runId: safeRunId,
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
          summary: input.summary,
          passed: input.passed,
          checks: input.checks.map((check) => ({
            name: check.name,
            passed: check.passed,
            ...(check.detail !== undefined ? { detail: check.detail } : {}),
          })),
          screenshotPaths: [...(input.screenshotPaths ?? [])],
          ...(input.logExcerpt !== undefined ? { logExcerpt: input.logExcerpt } : {}),
          ...(input.prUrl !== undefined ? { prUrl: input.prUrl } : {}),
          createdAt,
        };
        const validated = yield* decodeVerificationArtifactUnknown(candidate).pipe(
          Effect.mapError(wrapError("recordEvidence", "Invalid verification artifact payload.")),
        );

        const runEvidenceDir = path.join(evidenceRootDir, safeRunId);
        yield* ensureDir(runEvidenceDir);
        const artifactPath = path.join(runEvidenceDir, `${artifactId}.json`);
        const encodedJson = yield* encodeVerificationArtifactJson(validated).pipe(
          Effect.mapError(wrapError("recordEvidence", `Failed to encode ${artifactPath}.`)),
        );
        yield* fs
          .writeFileString(artifactPath, `${encodedJson}\n`)
          .pipe(Effect.mapError(wrapError("recordEvidence", `Failed to write ${artifactPath}.`)));

        return validated;
      });

      const listEvidence = Effect.fn("BotRegistryService.listEvidence")(function* (runId: string) {
        const safeRunId = yield* assertSafeId(runId, "runId");
        const runEvidenceDir = path.join(evidenceRootDir, safeRunId);
        const exists = yield* fs.exists(runEvidenceDir).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return [];
        }
        const entries = yield* fs
          .readDirectory(runEvidenceDir)
          .pipe(Effect.mapError(wrapError("listEvidence", `Failed to read ${runEvidenceDir}.`)));
        const items: Array<VerificationArtifact> = [];
        for (const entry of entries.toSorted()) {
          if (!entry.endsWith(".json")) {
            continue;
          }
          const fullPath = path.join(runEvidenceDir, entry);
          const rawJson = yield* fs
            .readFileString(fullPath)
            .pipe(Effect.mapError(wrapError("listEvidence", `Failed to read ${fullPath}.`)));
          items.push(
            yield* decodeVerificationArtifactJson(rawJson).pipe(
              Effect.mapError(wrapError("listEvidence", `Invalid artifact JSON in ${fullPath}.`)),
            ),
          );
        }
        return items;
      });

      const recordRunSummary = Effect.fn("BotRegistryService.recordRunSummary")(function* (
        summary: FactoryRunSummary,
      ) {
        const validated = yield* decodeFactoryRunSummaryUnknown(summary).pipe(
          Effect.mapError(wrapError("recordRunSummary", "Invalid factory run summary payload.")),
        );
        const safeRunId = yield* assertSafeId(validated.runId, "runId");
        yield* ensureDir(runsDir);
        const targetPath = path.join(runsDir, `${safeRunId}.json`);
        const encodedJson = yield* encodeFactoryRunSummaryJson(validated).pipe(
          Effect.mapError(wrapError("recordRunSummary", `Failed to encode ${targetPath}.`)),
        );
        yield* fs
          .writeFileString(targetPath, `${encodedJson}\n`)
          .pipe(Effect.mapError(wrapError("recordRunSummary", `Failed to write ${targetPath}.`)));
        return validated;
      });

      const listRunSummaries = Effect.fn("BotRegistryService.listRunSummaries")(function* () {
        yield* ensureDir(runsDir);
        const entries = yield* fs
          .readDirectory(runsDir)
          .pipe(Effect.mapError(wrapError("listRunSummaries", `Failed to read ${runsDir}.`)));
        const items: Array<FactoryRunSummary> = [];
        for (const entry of entries.toSorted()) {
          if (!entry.endsWith(".json")) {
            continue;
          }
          const fullPath = path.join(runsDir, entry);
          const rawJson = yield* fs
            .readFileString(fullPath)
            .pipe(Effect.mapError(wrapError("listRunSummaries", `Failed to read ${fullPath}.`)));
          const decoded = yield* decodeFactoryRunSummaryJson(rawJson).pipe(
            Effect.mapError(
              wrapError("listRunSummaries", `Invalid FactoryRunSummary JSON in ${fullPath}.`),
            ),
          );
          const evidence = yield* listEvidence(decoded.runId);
          items.push({
            ...decoded,
            evidenceCount: Math.max(decoded.evidenceCount, evidence.length),
          });
        }
        return items.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      });

      const readBlueprintOverrides = Effect.fn("BotRegistryService.readBlueprintOverrides")(
        function* () {
          const exists = yield* fs
            .exists(blueprintsStatePath)
            .pipe(Effect.orElseSucceed(() => false));
          if (!exists) {
            return {};
          }
          const rawJson = yield* fs
            .readFileString(blueprintsStatePath)
            .pipe(
              Effect.mapError(
                wrapError("readBlueprintOverrides", `Failed to read ${blueprintsStatePath}.`),
              ),
            );
          return yield* decodeBlueprintOverridesJson(rawJson).pipe(
            Effect.mapError(
              wrapError("readBlueprintOverrides", `Invalid JSON in ${blueprintsStatePath}.`),
            ),
          );
        },
      );

      const writeBlueprintOverrides = Effect.fn("BotRegistryService.writeBlueprintOverrides")(
        function* (overrides: typeof BlueprintOverridesMapSchema.Type) {
          yield* ensureDir(hippoStateDir);
          const encodedJson = yield* encodeBlueprintOverridesJson(overrides).pipe(
            Effect.mapError(
              wrapError("writeBlueprintOverrides", `Failed to encode ${blueprintsStatePath}.`),
            ),
          );
          yield* fs
            .writeFileString(blueprintsStatePath, `${encodedJson}\n`)
            .pipe(
              Effect.mapError(
                wrapError("writeBlueprintOverrides", `Failed to write ${blueprintsStatePath}.`),
              ),
            );
        },
      );

      const listBlueprints = Effect.fn("BotRegistryService.listBlueprints")(function* () {
        const overrides = yield* readBlueprintOverrides();
        const publicWebhookBase = yield* readPublicWebhookBaseUrl().pipe(
          Effect.orElseSucceed(() => Option.none<string>()),
        );
        const repoWorkflowsDir = yield* findRepoHippoDir("blueprints");
        const repoFiles = Option.isSome(repoWorkflowsDir)
          ? yield* fs
              .readDirectory(repoWorkflowsDir.value)
              .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
          : [];
        const userWorkflowFiles = yield* fs
          .readDirectory(config.workflowsDir)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));

        const seenNames = new Set<string>();
        const seenFiles = new Set<string>();
        const blueprints: Array<FactoryBlueprintSummary> = [];

        const buildWebhookEntries = (workflowName: string, webhookNames: ReadonlyArray<string>) =>
          Effect.forEach(webhookNames, (hookName) =>
            Effect.gen(function* () {
              const hookId = `wf-${encodeURIComponent(workflowName)}.${encodeURIComponent(hookName)}`;
              const relativePath = `/api/hooks/${hookId}`;
              const resolvedUrl = Option.isSome(publicWebhookBase)
                ? yield* resolvePublicWebhookUrl(publicWebhookBase.value, relativePath).pipe(
                    Effect.orElseSucceed(() => relativePath),
                  )
                : relativePath;
              return { name: hookName, url: resolvedUrl };
            }),
          );

        for (const seed of STARTER_BLUEPRINTS) {
          seenNames.add(seed.name);
          seenFiles.add(seed.fileName);
          const override = overrides[seed.name];
          const enabledInWorkflowsDir = userWorkflowFiles.includes(seed.fileName);
          const enabled =
            override !== undefined
              ? override.enabled
              : enabledInWorkflowsDir || seed.defaultEnabled;
          const webhookUrls = yield* buildWebhookEntries(seed.name, seed.webhookNames);
          blueprints.push({
            name: seed.name,
            fileName: seed.fileName,
            title: seed.title,
            description: seed.description,
            stage: seed.stage,
            enabled,
            trustLevel: override?.trustLevel ?? seed.defaultTrustLevel,
            webhookUrls,
          });
        }

        for (const file of repoFiles.toSorted()) {
          if (!file.endsWith(".ts") || file.startsWith("_") || seenFiles.has(file)) {
            continue;
          }
          const name = file.slice(0, -3);
          if (seenNames.has(name)) {
            continue;
          }
          seenNames.add(name);
          seenFiles.add(file);
          const override = overrides[name];
          blueprints.push({
            name,
            fileName: file,
            title: name,
            description: `Blueprint workflow (${file})`,
            stage: "build",
            enabled: override?.enabled ?? userWorkflowFiles.includes(file),
            trustLevel: override?.trustLevel ?? "draft_verify",
            webhookUrls: [],
          });
        }

        return blueprints;
      });

      const toggleBlueprint = Effect.fn("BotRegistryService.toggleBlueprint")(function* (
        name: string,
        input: BlueprintToggleInput,
      ) {
        const safeName = yield* assertSafeId(name, "blueprintName");
        const currentList = yield* listBlueprints();
        const existing = currentList.find((bp) => bp.name === safeName);
        if (existing === undefined) {
          return yield* new BotRegistryError({
            operation: "toggleBlueprint",
            message: `Unknown blueprint: ${safeName}`,
          });
        }

        const overrides = { ...(yield* readBlueprintOverrides()) };
        overrides[safeName] = {
          enabled: input.enabled,
          trustLevel: input.trustLevel ?? existing.trustLevel,
        };
        yield* writeBlueprintOverrides(overrides);

        // Mirror starter blueprint file into workflowsDir when present in repo hippo/blueprints.
        const repoWorkflowsDir = yield* findRepoHippoDir("blueprints");
        if (Option.isSome(repoWorkflowsDir)) {
          const sourceFile = path.join(repoWorkflowsDir.value, existing.fileName);
          const targetFile = path.join(config.workflowsDir, existing.fileName);
          const sourceExists = yield* fs.exists(sourceFile).pipe(Effect.orElseSucceed(() => false));
          if (sourceExists) {
            if (input.enabled) {
              yield* ensureDir(config.workflowsDir);
              const content = yield* fs
                .readFileString(sourceFile)
                .pipe(
                  Effect.mapError(wrapError("toggleBlueprint", `Failed to read ${sourceFile}.`)),
                );
              yield* fs
                .writeFileString(targetFile, content)
                .pipe(
                  Effect.mapError(wrapError("toggleBlueprint", `Failed to write ${targetFile}.`)),
                );
            } else if (yield* fs.exists(targetFile).pipe(Effect.orElseSucceed(() => false))) {
              yield* fs
                .remove(targetFile)
                .pipe(
                  Effect.mapError(wrapError("toggleBlueprint", `Failed to remove ${targetFile}.`)),
                );
            }
          }
        }

        const updatedList = yield* listBlueprints();
        const updated = updatedList.find((bp) => bp.name === safeName);
        return (
          updated ?? {
            ...existing,
            enabled: input.enabled,
            trustLevel: input.trustLevel ?? existing.trustLevel,
          }
        );
      });

      yield* seedDefaults();

      return BotRegistryService.of({
        seedDefaults,
        listBots,
        getBot,
        upsertBot,
        deleteBot,
        findBotByWebhookName,
        recordEvidence,
        listEvidence,
        recordRunSummary,
        listRunSummaries,
        listBlueprints,
        toggleBlueprint,
      });
    }),
  );
}
