const { workflow, agent, step, ask, within, stop, store, start, title, tags, subject } = T3;

const WORKFLOW_NAME = "hippo-inner-loop-build";
const LIVE_VERIFY_REF = { name: "hippo-live-verify", version: 1 } as never;
const DEFAULT_MAX_BUILD_RETRIES = 3;

const ValidationContractItem = Schema.Struct({
  id: Schema.String,
  assertion: Schema.String,
  verificationMethod: Schema.String,
  expectedOutcome: Schema.String,
});

const InnerLoopPayload = Schema.Struct({
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  requestKey: Schema.optional(Schema.String),
  title: Schema.String,
  cleanBuilderBrief: Schema.String,
  specMarkdown: Schema.optional(Schema.String),
  validationContract: Schema.optional(Schema.Array(ValidationContractItem)),
  issueUrl: Schema.optional(Schema.String),
  baseBranch: Schema.optional(Schema.String),
  targetFiles: Schema.optional(Schema.Array(Schema.String)),
  riskLevel: Schema.optional(Schema.Literals(["low", "medium", "high"])),
  autoVerify: Schema.optional(Schema.Boolean),
});

const RepoConfigStoreSchema = Schema.Record(Schema.String, Schema.Json);

const LoadedBuildConfig = Schema.Struct({
  project: Schema.String,
  environment: Schema.NullOr(Schema.String),
  builderModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  builderModelId: Schema.NullOr(Schema.String),
  baseBranch: Schema.String,
  maxBuilders: Schema.Number,
  maxRetries: Schema.Number,
});

const CheckResult = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  passed: Schema.Boolean,
  summary: Schema.String,
});

const BuildAgentOutput = Schema.Struct({
  branch: Schema.String,
  prUrl: Schema.NullOr(Schema.String),
  commitSha: Schema.NullOr(Schema.String),
  checksPassed: Schema.Boolean,
  checks: Schema.Array(CheckResult),
  changedFiles: Schema.Array(Schema.String),
  summary: Schema.String,
  failureDetail: Schema.NullOr(Schema.String),
});

const BuildRecord = Schema.Struct({
  requestKey: Schema.String,
  runId: Schema.String,
  project: Schema.String,
  branch: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  checksPassed: Schema.Boolean,
  attempts: Schema.Number,
  updatedAtMs: Schema.Number,
});

const InnerLoopResult = Schema.Struct({
  requestKey: Schema.String,
  branch: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  checksPassed: Schema.Boolean,
  attempts: Schema.Number,
  verifyDispatched: Schema.Boolean,
  verifyRunId: Schema.NullOr(Schema.String),
  verifyError: Schema.NullOr(Schema.String),
  summary: Schema.String,
});

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const isHttpUrl = (value: string | null | undefined): value is string => {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const isTrackerIssueUrl = (value: string | null | undefined): value is string => {
  if (!isHttpUrl(value)) return false;
  return /\/issues\/\d+|linear\.app\/|\/-\/issues\/|atlassian\.net\/browse\//i.test(value);
};

const sanitizeKey = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "build";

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

const formatBuilderBrief = (
  payload: typeof InnerLoopPayload.Type,
  baseBranch: string,
  requestKey: string,
): string => {
  const contract = payload.validationContract ?? [];
  const targetFiles = payload.targetFiles ?? [];
  return [
    "You are the Hippo Inner-Loop Builder operating with poteto-mode engineering discipline.",
    "Work ONLY in your isolated git worktree. Keep your changes focused, minimal, and faithful to existing architecture.",
    "Preserve unrelated comments and docstrings. Never force-push and never merge PRs.",
    "",
    `Task Title: ${payload.title}`,
    `Request Key: ${requestKey}`,
    `Target Base Branch: ${baseBranch}`,
    ...(payload.issueUrl !== undefined ? [`Issue URL: ${payload.issueUrl}`] : []),
    ...(payload.riskLevel !== undefined ? [`Risk Level: ${payload.riskLevel}`] : []),
    "",
    "Clean Builder Brief:",
    payload.cleanBuilderBrief,
    ...(targetFiles.length > 0
      ? ["", "Expected Target Files:", ...targetFiles.map((f) => `- ${f}`)]
      : []),
    ...(contract.length > 0
      ? [
          "",
          "Pre-Code Validation Contract (all assertions must be backed by code and tests):",
          ...contract.map(
            (item) =>
              `- [${item.id}] (${item.verificationMethod}) ${item.assertion} -> Expected: ${item.expectedOutcome}`,
          ),
        ]
      : []),
    ...(payload.specMarkdown !== undefined
      ? ["", "Reference Specification:", payload.specMarkdown]
      : []),
    "",
    "Execution Requirements:",
    "1. Implement the fix/feature cleanly in this worktree.",
    "2. Run all relevant deterministic checks (typecheck, lint, unit/integration tests) and record exact commands and outcomes.",
    `3. If deterministic checks pass, commit your changes, push your branch, and open a DRAFT pull request targeting ${baseBranch} (do NOT mark ready for review and do NOT merge).`,
    "4. If checks fail after honest investigation, report checksPassed: false and exact failureDetail so the bounded retry loop can recover.",
  ].join("\n");
};

const innerLoopBuild = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: InnerLoopPayload,
    returns: InnerLoopResult,
    asks: {
      "build-escalation": "Builder failed after max retries; choose next action",
    },
  },
  Effect.fn(function* (payload, run) {
    const requestKey = sanitizeKey(payload.requestKey ?? `build-${run.id.slice(-10)}`);
    yield* title(`Build: ${payload.title}`);
    yield* tags([
      "hippo",
      "build",
      ...(payload.riskLevel !== undefined ? [payload.riskLevel] : []),
    ]);
    if (isHttpUrl(payload.issueUrl)) {
      yield* subject(payload.issueUrl);
    }

    const config = yield* step(
      "load-repo-config",
      { returns: LoadedBuildConfig },
      Effect.gen(function* () {
        const candidates = [...(payload.project !== undefined ? [payload.project] : []), "default"];
        let rawConfig: Record<string, Schema.Json> | undefined;
        for (const candidate of candidates) {
          const found = yield* store.entry(`hippo:config:${candidate}`, RepoConfigStoreSchema).get;
          if (Option.isSome(found)) {
            rawConfig = found.value;
            break;
          }
        }
        const project = asString(rawConfig?.project) ?? payload.project ?? "default";
        const environment =
          payload.environment ??
          asString(rawConfig?.builderEnvironment) ??
          asString(rawConfig?.environment);
        const builderModel = parseModelSpec(rawConfig?.builderModel);
        const builderModelId =
          builderModel !== null ? `${builderModel.instanceId}:${builderModel.model}` : null;
        const baseBranch = payload.baseBranch ?? asString(rawConfig?.baseBranch) ?? "main";
        const rawBuilders =
          typeof rawConfig?.maxBuilders === "number" && Number.isInteger(rawConfig.maxBuilders)
            ? rawConfig.maxBuilders
            : 2;
        const maxBuilders = Math.max(1, Math.min(16, rawBuilders));
        const rawRetries =
          typeof rawConfig?.buildMaxRetries === "number" &&
          Number.isInteger(rawConfig.buildMaxRetries)
            ? rawConfig.buildMaxRetries
            : DEFAULT_MAX_BUILD_RETRIES;
        const maxRetries = Math.max(1, Math.min(3, rawRetries));
        return {
          project,
          environment,
          builderModel,
          builderModelId,
          baseBranch,
          maxBuilders,
          maxRetries,
        };
      }),
    );

    const buildResult = yield* within(
      "factory-builders",
      { limit: config.maxBuilders },
      Effect.gen(function* () {
        let activeThread:
          | { readonly threadId: string; readonly environment?: string | undefined }
          | undefined;
        let lastOutput: typeof BuildAgentOutput.Type | null = null;
        let lastFailure = "Builder did not complete.";
        let attemptsUsed = 0;

        for (let attempt = 1; attempt <= config.maxRetries; attempt++) {
          attemptsUsed = attempt;
          const stepName = `build-attempt-${attempt}`;
          const currentThread:
            | { readonly threadId: string; readonly environment?: string | undefined }
            | undefined = activeThread;
          const attemptBrief: string =
            attempt === 1 || currentThread === undefined
              ? formatBuilderBrief(payload, config.baseBranch, requestKey)
              : [
                  `Retry attempt ${attempt} of ${config.maxRetries}.`,
                  `Previous failure: ${lastFailure}`,
                  ...(lastOutput !== null
                    ? [
                        "Previous check statuses:",
                        ...lastOutput.checks.map(
                          (c) =>
                            `- ${c.name} (${c.command}): ${c.passed ? "PASS" : "FAIL"} - ${c.summary}`,
                        ),
                      ]
                    : []),
                  `Fix the remaining deterministic check failures or missing Draft PR against ${config.baseBranch}, re-run typecheck/lint/tests, push, and submit updated BuildAgentOutput.`,
                ].join("\n\n");

          const result =
            currentThread === undefined
              ? yield* agent.try(stepName, {
                  project: config.project,
                  ...(config.environment !== null ? { environment: config.environment } : {}),
                  ...(config.builderModel !== null ? { model: config.builderModel } : {}),
                  workspace: {
                    type: "worktree",
                    baseRef: `origin/${config.baseBranch}`,
                    startFromOrigin: true,
                  },
                  ...(isTrackerIssueUrl(payload.issueUrl)
                    ? { issue: { project: config.project, url: payload.issueUrl } }
                    : {}),
                  runtimeMode: "full-access",
                  timeout: "90 minutes",
                  brief: attemptBrief,
                  returns: BuildAgentOutput,
                })
              : yield* agent.try(stepName, {
                  thread: currentThread,
                  timeout: "60 minutes",
                  brief: attemptBrief,
                  returns: BuildAgentOutput,
                });

          if (result.outcome === "failed") {
            lastFailure = result.reason;
            if (result.thread !== undefined) {
              activeThread = result.thread;
            }
            continue;
          }

          activeThread = result.thread;
          lastOutput = result.value;

          if (result.value.checksPassed && result.value.prUrl !== null) {
            return {
              succeeded: true,
              attempts: attemptsUsed,
              output: result.value,
              failure: null as string | null,
            };
          }

          lastFailure =
            result.value.failureDetail ??
            (!result.value.checksPassed
              ? "Deterministic checks did not pass."
              : "No Draft PR URL was opened.");
        }

        return {
          succeeded: false,
          attempts: attemptsUsed,
          output: lastOutput,
          failure: lastFailure,
        };
      }),
    );

    let finalOutput = buildResult.output;
    let finalSucceeded = buildResult.succeeded;

    if (!finalSucceeded) {
      const hasPr = finalOutput !== null && isHttpUrl(finalOutput.prUrl);
      const answer = yield* ask("escalate-build-failure", {
        kind: "build-escalation",
        title: `Build failed after ${buildResult.attempts} attempts: ${payload.title}`,
        choices: [
          ...(hasPr
            ? [
                {
                  value: "verify-anyway",
                  description: "Proceed to live verification on the existing Draft PR",
                },
              ]
            : []),
          {
            value: "abort",
            description: "Stop this build run",
            requireReason: true,
          },
        ],
        data: {
          requestKey,
          attempts: buildResult.attempts,
          failure: buildResult.failure ?? "Unknown build failure",
          branch: finalOutput?.branch ?? null,
          prUrl: finalOutput?.prUrl ?? null,
          checks: finalOutput?.checks ?? [],
        },
        ...(hasPr && finalOutput?.prUrl != null
          ? { links: [{ label: "Draft PR", url: finalOutput.prUrl }] }
          : {}),
        timeout: "3 days",
      });

      if (Option.isNone(answer) || answer.value.choice !== "verify-anyway") {
        const stopReason = Option.isNone(answer)
          ? `Build failed and escalation timed out: ${buildResult.failure ?? ""}`
          : `Build aborted by human (${answer.value.reason ?? "no reason"}): ${buildResult.failure ?? ""}`;
        return yield* stop(stopReason);
      }
      finalSucceeded = true;
    }

    const branch = finalOutput?.branch ?? null;
    const prUrl = finalOutput?.prUrl ?? null;
    const checksPassed = finalOutput?.checksPassed ?? false;
    const summary = finalOutput?.summary ?? "Build completed.";

    yield* step(
      "record-build-state",
      { returns: Schema.Void },
      Effect.flatMap(
        Effect.clockWith((clock) => clock.currentTimeMillis),
        (updatedAtMs) =>
          store.entry(`hippo:build:${requestKey}`, BuildRecord).set({
            requestKey,
            runId: run.id,
            project: config.project,
            branch,
            prUrl,
            checksPassed,
            attempts: buildResult.attempts,
            updatedAtMs,
          }),
      ),
    );

    if (isHttpUrl(prUrl)) {
      yield* subject(prUrl);
    }

    const verifyDispatch = yield* step(
      "dispatch-live-verify",
      {
        returns: Schema.Struct({
          verifyDispatched: Schema.Boolean,
          verifyRunId: Schema.NullOr(Schema.String),
          verifyError: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        if (payload.autoVerify === false || !isHttpUrl(prUrl) || branch === null) {
          return {
            verifyDispatched: false,
            verifyRunId: null,
            verifyError:
              payload.autoVerify === false
                ? null
                : "Cannot dispatch live verification without a PR URL and branch.",
          };
        }
        return yield* start(
          LIVE_VERIFY_REF,
          {
            project: config.project,
            prUrl,
            branch,
            baseBranch: config.baseBranch,
            title: payload.title,
            requestKey,
            validationContract: payload.validationContract ?? [],
            ...(payload.issueUrl !== undefined ? { issueUrl: payload.issueUrl } : {}),
            ...(config.builderModelId !== null ? { builderModelId: config.builderModelId } : {}),
          },
          {
            key: `verify:${requestKey}:${run.id.slice(-8)}`,
            subject: prUrl,
          },
        ).pipe(
          Effect.map((res) => ({
            verifyDispatched: true,
            verifyRunId: res.runId,
            verifyError: null as string | null,
          })),
          Effect.catch((error) =>
            Effect.succeed({
              verifyDispatched: false,
              verifyRunId: null as string | null,
              verifyError: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }),
    );

    return {
      requestKey,
      branch,
      prUrl,
      checksPassed,
      attempts: buildResult.attempts,
      verifyDispatched: verifyDispatch.verifyDispatched,
      verifyRunId: verifyDispatch.verifyRunId,
      verifyError: verifyDispatch.verifyError,
      summary,
    };
  }),
);

export default [innerLoopBuild];
