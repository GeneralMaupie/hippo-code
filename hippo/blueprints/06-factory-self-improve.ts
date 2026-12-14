const { workflow, agent, step, ask, skip, stop, store, runs, title, tags, daily, Tick } = T3;

const WORKFLOW_NAME = "hippo-factory-self-improve";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const SelfImproveManualPayload = Schema.Struct({
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  baseBranch: Schema.optional(Schema.String),
  lookbackDays: Schema.optional(Schema.Int),
});

const SelfImprovePayload = Schema.Union([Tick, SelfImproveManualPayload]);

const StoreJsonRow = Schema.Record(Schema.String, Schema.Json);

const RunFailureSample = Schema.Struct({
  runId: Schema.String,
  workflow: Schema.String,
  title: Schema.String,
  status: Schema.String,
  detail: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
});

const CooldownSample = Schema.Struct({
  prUrl: Schema.String,
  reason: Schema.String,
});

const TelemetrySummary = Schema.Struct({
  project: Schema.NullOr(Schema.String),
  environment: Schema.NullOr(Schema.String),
  baseBranch: Schema.String,
  improverModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  builderModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  failedOrPausedRuns: Schema.Array(RunFailureSample),
  rejectionCooldowns: Schema.Array(CooldownSample),
  failedVerificationCount: Schema.Number,
  totalIssuesToAnalyze: Schema.Number,
});

const GuardrailProposal = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["lint", "type", "architecture", "feature-map", "test"]),
  recurringPattern: Schema.String,
  mechanicalGuardrail: Schema.String,
  targetFiles: Schema.Array(Schema.String),
});

const CorrectAnalysisOutput = Schema.Struct({
  worthGuardrailPr: Schema.Boolean,
  summary: Schema.String,
  proposals: Schema.Array(GuardrailProposal),
  prTitle: Schema.String,
  prBody: Schema.String,
});

const GuardrailPrOutput = Schema.Struct({
  prUrl: Schema.NullOr(Schema.String),
  branch: Schema.String,
  checksPassed: Schema.Boolean,
  summary: Schema.String,
});

const SelfImproveHistoryRecord = Schema.Struct({
  runId: Schema.String,
  project: Schema.String,
  analyzedIssues: Schema.Number,
  proposalCount: Schema.Number,
  prUrl: Schema.NullOr(Schema.String),
  completedAtMs: Schema.Number,
});

const SelfImproveResult = Schema.Struct({
  project: Schema.String,
  analyzedIssues: Schema.Number,
  proposalCount: Schema.Number,
  prOpened: Schema.Boolean,
  prUrl: Schema.NullOr(Schema.String),
  summary: Schema.String,
});

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const parseModelSpec = (
  raw: unknown,
): { readonly instanceId: string; readonly model: string } | null => {
  if (typeof raw === "string") {
    const idx = raw.indexOf(":");
    if (idx > 0 && idx < raw.length - 1) {
      return { instanceId: raw.slice(0, idx), model: raw.slice(idx + 1) };
    }
    return null;
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.instanceId === "string" && typeof obj.model === "string") {
      return { instanceId: obj.instanceId, model: obj.model };
    }
  }
  return null;
};

const factorySelfImprove = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: SelfImprovePayload,
    returns: SelfImproveResult,
    triggers: [daily("06:00", { weekdays: [1] }) as never],
    asks: {
      "guardrail-proposal": "Approve factory self-improvement mechanical guardrail PR?",
    },
  },
  Effect.fn(function* (payload, run) {
    yield* title("Factory Self-Improve Weekly Audit");
    yield* tags(["hippo", "self-improve", "correct"]);

    const telemetry = yield* step(
      "collect-factory-telemetry",
      { returns: TelemetrySummary },
      Effect.gen(function* () {
        const manualProject =
          "project" in payload && typeof payload.project === "string" ? payload.project : undefined;
        const manualEnv =
          "environment" in payload && typeof payload.environment === "string"
            ? payload.environment
            : undefined;
        const manualBase =
          "baseBranch" in payload && typeof payload.baseBranch === "string"
            ? payload.baseBranch
            : undefined;
        const lookbackDays =
          "lookbackDays" in payload && typeof payload.lookbackDays === "number"
            ? Math.max(1, Math.min(30, payload.lookbackDays))
            : 7;
        const cutoffMs =
          (yield* Effect.clockWith((clock) => clock.currentTimeMillis)) -
          Math.max(SEVEN_DAYS_MS, lookbackDays * 24 * 60 * 60 * 1000);

        const configs = yield* store.entries("hippo:config:", StoreJsonRow);
        const primaryConfig =
          (manualProject !== undefined
            ? configs.find(
                (entry) =>
                  entry.key === `hippo:config:${manualProject}` ||
                  asString(entry.value.project) === manualProject,
              )?.value
            : undefined) ??
          configs.find((entry) => entry.key === "hippo:config:default")?.value ??
          configs[0]?.value;

        const project = asString(primaryConfig?.project) ?? manualProject ?? null;
        const environment =
          manualEnv ??
          asString(primaryConfig?.improverEnvironment) ??
          asString(primaryConfig?.environment);
        const baseBranch = manualBase ?? asString(primaryConfig?.baseBranch) ?? "main";
        const improverModel = parseModelSpec(
          primaryConfig?.improverModel ?? primaryConfig?.architectModel,
        );
        const builderModel = parseModelSpec(primaryConfig?.builderModel);

        const recentRuns = yield* runs({ limit: 200 });
        const failedOrPausedRuns = recentRuns
          .filter((r) => {
            if (!r.workflow.startsWith("hippo-")) return false;
            const startedMs = Date.parse(r.startedAt);
            if (!Number.isNaN(startedMs) && startedMs < cutoffMs) return false;
            return r.status === "paused" || r.status === "stopped" || r.status === "cancelled";
          })
          .slice(0, 30)
          .map((r) => ({
            runId: r.id,
            workflow: r.workflow,
            title: r.title,
            status: r.status,
            detail: r.detail,
            startedAt: r.startedAt,
          }));

        const cooldownEntries = yield* store.entries("hippo:review:cooldown:", StoreJsonRow);
        const rejectionCooldowns = cooldownEntries
          .filter((entry) => {
            const rejectedAt = entry.value.rejectedAtMs;
            return typeof rejectedAt === "number" ? rejectedAt >= cutoffMs : true;
          })
          .slice(0, 20)
          .map((entry) => ({
            prUrl: asString(entry.value.prUrl) ?? entry.key,
            reason: asString(entry.value.reason) ?? "Human rejection",
          }));

        const evidenceEntries = yield* store.entries("hippo:evidence:", StoreJsonRow);
        const failedVerificationCount = evidenceEntries.filter(
          (entry) => entry.value.passed === false,
        ).length;

        return {
          project,
          environment,
          baseBranch,
          improverModel,
          builderModel,
          failedOrPausedRuns,
          rejectionCooldowns,
          failedVerificationCount,
          totalIssuesToAnalyze:
            failedOrPausedRuns.length + rejectionCooldowns.length + failedVerificationCount,
        };
      }),
    );

    if (telemetry.project === null) {
      return yield* skip(
        "No project configured in store under hippo:config:<project>; skipping weekly self-improve.",
      );
    }

    if (telemetry.totalIssuesToAnalyze === 0) {
      return yield* stop(
        "No failed, paused, stopped, or rejected factory runs in the audit window.",
      );
    }

    const analysis = yield* agent("analyze-and-propose-guardrails", {
      project: telemetry.project,
      ...(telemetry.environment !== null ? { environment: telemetry.environment } : {}),
      ...(telemetry.improverModel !== null ? { model: telemetry.improverModel } : {}),
      runtimeMode: "approval-required",
      interactionMode: "plan",
      timeout: "45 minutes",
      brief: [
        "You are the Hippo Factory Improver applying pstack /correct principles.",
        "Do NOT edit files or open PRs yet. Inspect the codebase and recent factory failure telemetry to propose MECHANICAL guardrails.",
        "",
        "pstack /correct discipline:",
        "- NEVER propose vague prompt instructions or reminders.",
        "- Convert recurring bugs, paused runs, verification failures, and human review rejections into enforceable mechanical guardrails:",
        "  lint rules, stricter TypeScript/Schema types, architectural boundary checks, updated feature maps / verification skills, or regression tests.",
        "",
        `Failed/Paused/Stopped Factory Runs (${telemetry.failedOrPausedRuns.length}):`,
        ...telemetry.failedOrPausedRuns.map(
          (r) =>
            `- [${r.workflow}] ${r.title} (${r.status}): ${r.detail ?? "no detail"} (runId=${r.runId})`,
        ),
        "",
        `Human Review Rejections / Cooldowns (${telemetry.rejectionCooldowns.length}):`,
        ...telemetry.rejectionCooldowns.map((c) => `- ${c.prUrl}: ${c.reason}`),
        "",
        `Failed Live Verification Artifacts: ${telemetry.failedVerificationCount}`,
        "",
        "Produce concrete, scoped guardrail proposals (worthGuardrailPr, summary, proposals, prTitle, prBody).",
      ].join("\n"),
      returns: CorrectAnalysisOutput,
    });

    if (!analysis.value.worthGuardrailPr || analysis.value.proposals.length === 0) {
      return {
        project: telemetry.project,
        analyzedIssues: telemetry.totalIssuesToAnalyze,
        proposalCount: 0,
        prOpened: false,
        prUrl: null,
        summary: analysis.value.summary,
      };
    }

    const approval = yield* ask("approve-guardrail-pr", {
      kind: "guardrail-proposal",
      title: `Approve weekly guardrail PR (${analysis.value.proposals.length} proposals): ${analysis.value.prTitle}`,
      choices: [
        {
          value: "create-pr",
          description: "Implement approved mechanical guardrails in a worktree and open Draft PR",
        },
        {
          value: "revise",
          description: "Revise guardrail proposals with my guidance",
          requireReason: true,
        },
        {
          value: "skip",
          description: "Skip opening a guardrail PR this week",
        },
      ],
      data: {
        project: telemetry.project,
        analyzedIssues: telemetry.totalIssuesToAnalyze,
        summary: analysis.value.summary,
        proposals: analysis.value.proposals,
        prTitle: analysis.value.prTitle,
      },
      timeout: "4 days",
    });

    if (Option.isNone(approval) || approval.value.choice === "skip") {
      return {
        project: telemetry.project,
        analyzedIssues: telemetry.totalIssuesToAnalyze,
        proposalCount: analysis.value.proposals.length,
        prOpened: false,
        prUrl: null,
        summary: Option.isNone(approval)
          ? "Guardrail PR approval timed out."
          : "Guardrail PR skipped by human.",
      };
    }

    let approvedPlan = analysis.value;
    if (approval.value.choice === "revise") {
      const revised = yield* agent("revise-guardrail-proposal", {
        thread: analysis.thread,
        timeout: "25 minutes",
        brief: [
          "Revise the mechanical guardrail proposals using the human reviewer's notes.",
          `Guidance: ${approval.value.reason ?? ""}`,
        ].join("\n\n"),
        returns: CorrectAnalysisOutput,
      });
      approvedPlan = revised.value;

      const confirm = yield* ask("approve-revised-guardrail-pr", {
        kind: "guardrail-proposal",
        title: `Confirm revised guardrail PR: ${approvedPlan.prTitle}`,
        choices: [
          {
            value: "create-pr",
            description: "Implement revised guardrails and open Draft PR",
          },
          {
            value: "skip",
            description: "Skip opening PR",
          },
        ],
        data: {
          summary: approvedPlan.summary,
          proposals: approvedPlan.proposals,
        },
        timeout: "3 days",
      });

      if (Option.isNone(confirm) || confirm.value.choice !== "create-pr") {
        return {
          project: telemetry.project,
          analyzedIssues: telemetry.totalIssuesToAnalyze,
          proposalCount: approvedPlan.proposals.length,
          prOpened: false,
          prUrl: null,
          summary: "Revised guardrail PR was not approved.",
        };
      }
    }

    const prBuild = yield* agent("implement-guardrail-pr", {
      project: telemetry.project,
      ...(telemetry.environment !== null ? { environment: telemetry.environment } : {}),
      ...(telemetry.builderModel !== null ? { model: telemetry.builderModel } : {}),
      workspace: {
        type: "worktree",
        baseRef: `origin/${telemetry.baseBranch}`,
        startFromOrigin: true,
      },
      runtimeMode: "full-access",
      timeout: "60 minutes",
      brief: [
        "Implement the approved mechanical guardrails in this isolated worktree.",
        `Target base branch: ${telemetry.baseBranch}`,
        `PR Title: ${approvedPlan.prTitle}`,
        "",
        "Approved Proposals:",
        ...approvedPlan.proposals.map(
          (p) =>
            `- [${p.id}] (${p.kind}) Pattern: ${p.recurringPattern}\n  Guardrail: ${p.mechanicalGuardrail}\n  Target files: ${p.targetFiles.join(", ")}`,
        ),
        "",
        "Instructions:",
        "1. Implement only the approved mechanical guardrails and corresponding regression tests.",
        "2. Run deterministic checks (typecheck, lint, tests) and confirm they pass.",
        `3. Commit, push, and open a DRAFT PR targeting ${telemetry.baseBranch} with title '${approvedPlan.prTitle}' (do NOT merge).`,
      ].join("\n"),
      returns: GuardrailPrOutput,
    });

    const project = telemetry.project;
    yield* step(
      "record-self-improve-run",
      { returns: Schema.Void },
      Effect.flatMap(
        Effect.clockWith((clock) => clock.currentTimeMillis),
        (completedAtMs) =>
          store.entry("hippo:self-improve:last", SelfImproveHistoryRecord).set({
            runId: run.id,
            project,
            analyzedIssues: telemetry.totalIssuesToAnalyze,
            proposalCount: approvedPlan.proposals.length,
            prUrl: prBuild.value.prUrl,
            completedAtMs,
          }),
      ),
    );

    return {
      project: telemetry.project,
      analyzedIssues: telemetry.totalIssuesToAnalyze,
      proposalCount: approvedPlan.proposals.length,
      prOpened: prBuild.value.prUrl !== null,
      prUrl: prBuild.value.prUrl,
      summary: prBuild.value.summary,
    };
  }),
);

export default [factorySelfImprove];
