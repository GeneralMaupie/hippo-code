const {
  workflow,
  agent,
  step,
  ask,
  stop,
  store,
  start,
  title,
  tags,
  subject,
  webhook,
  issues,
  WebhookRequest,
} = T3;

const WORKFLOW_NAME = "hippo-outer-loop-spec";
const INNER_LOOP_REF = { name: "hippo-inner-loop-build", version: 1 } as never;

const SpecManualPayload = Schema.Struct({
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  requestKey: Schema.optional(Schema.String),
  title: Schema.String,
  description: Schema.optional(Schema.String),
  issueUrl: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  triageSummary: Schema.optional(Schema.String),
  affectedFiles: Schema.optional(Schema.Array(Schema.String)),
  hints: Schema.optional(Schema.Array(Schema.String)),
  riskOverride: Schema.optional(Schema.Literals(["low", "medium", "high"])),
  autoDispatchBuild: Schema.optional(Schema.Boolean),
});

const SpecPayload = Schema.Union([WebhookRequest, SpecManualPayload]);

const NormalizedSpecInput = Schema.Struct({
  projectHint: Schema.NullOr(Schema.String),
  environmentHint: Schema.NullOr(Schema.String),
  requestKey: Schema.String,
  title: Schema.String,
  description: Schema.String,
  issueUrl: Schema.NullOr(Schema.String),
  source: Schema.String,
  triageSummary: Schema.NullOr(Schema.String),
  affectedFiles: Schema.Array(Schema.String),
  hints: Schema.Array(Schema.String),
  riskOverride: Schema.NullOr(Schema.Literals(["low", "medium", "high"])),
  autoDispatchBuild: Schema.Boolean,
});

const ValidationContractItem = Schema.Struct({
  id: Schema.String,
  assertion: Schema.String,
  verificationMethod: Schema.Literals([
    "unit-test",
    "integration-test",
    "live-browser",
    "api-check",
    "cli-check",
  ]),
  expectedOutcome: Schema.String,
});

const SpecOutput = Schema.Struct({
  specMarkdown: Schema.String,
  validationContract: Schema.Array(ValidationContractItem),
  cleanBuilderBrief: Schema.String,
  riskLevel: Schema.Literals(["low", "medium", "high"]),
  riskRationale: Schema.String,
  targetFiles: Schema.Array(Schema.String),
  outOfScope: Schema.Array(Schema.String),
});

const StoredSpecRecord = Schema.Struct({
  requestKey: Schema.String,
  runId: Schema.String,
  project: Schema.String,
  title: Schema.String,
  specMarkdown: Schema.String,
  validationContract: Schema.Array(ValidationContractItem),
  cleanBuilderBrief: Schema.String,
  riskLevel: Schema.Literals(["low", "medium", "high"]),
  targetFiles: Schema.Array(Schema.String),
  outOfScope: Schema.Array(Schema.String),
  approvedBy: Schema.NullOr(Schema.String),
  createdAtMs: Schema.Number,
});

const RepoConfigStoreSchema = Schema.Record(Schema.String, Schema.Json);

const LoadedSpecConfig = Schema.Struct({
  project: Schema.String,
  environment: Schema.NullOr(Schema.String),
  architectModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  baseBranch: Schema.String,
});

const SpecWorkflowResult = Schema.Struct({
  requestKey: Schema.String,
  riskLevel: Schema.Literals(["low", "medium", "high"]),
  approvedByHuman: Schema.Boolean,
  validationContractCount: Schema.Number,
  dispatched: Schema.Boolean,
  dispatchedRunId: Schema.NullOr(Schema.String),
  dispatchError: Schema.NullOr(Schema.String),
  specMarkdown: Schema.String,
  cleanBuilderBrief: Schema.String,
  validationContract: Schema.Array(ValidationContractItem),
});

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const asStringArray = (value: unknown): Array<string> =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];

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

const hashText = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

const sanitizeKey = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "spec";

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

const safeJsonParse = (raw: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const normalizeSpecPayload = (
  payload: typeof SpecPayload.Type,
  runId: string,
): typeof NormalizedSpecInput.Type => {
  if ("method" in payload && "headers" in payload && "body" in payload) {
    const json = safeJsonParse(payload.body);
    const reqTitle =
      asString(json?.title) ?? asString(json?.summary) ?? "External specification request";
    const description = asString(json?.description) ?? asString(json?.body) ?? payload.body;
    const issueUrl = asString(json?.issueUrl) ?? asString(json?.url);
    const riskRaw = asString(json?.riskOverride) ?? asString(json?.riskLevel);
    const riskOverride =
      riskRaw === "low" || riskRaw === "medium" || riskRaw === "high" ? riskRaw : null;
    const requestKey = sanitizeKey(
      asString(json?.requestKey) ??
        asString(payload.headers["idempotency-key"]) ??
        asString(payload.headers["x-delivery-id"]) ??
        `hook-${hashText(reqTitle + description)}`,
    );
    return {
      projectHint: asString(json?.project) ?? asString(payload.headers["x-hippo-project"]),
      environmentHint:
        asString(json?.environment) ?? asString(payload.headers["x-hippo-environment"]),
      requestKey,
      title: reqTitle,
      description,
      issueUrl,
      source: asString(json?.source) ?? "webhook",
      triageSummary: asString(json?.triageSummary),
      affectedFiles: asStringArray(json?.affectedFiles),
      hints: asStringArray(json?.hints),
      riskOverride,
      autoDispatchBuild:
        typeof json?.autoDispatchBuild === "boolean" ? json.autoDispatchBuild : true,
    };
  }

  return {
    projectHint: payload.project ?? null,
    environmentHint: payload.environment ?? null,
    requestKey: sanitizeKey(
      payload.requestKey ?? `spec-${hashText(payload.title)}-${runId.slice(-8)}`,
    ),
    title: payload.title,
    description: payload.description ?? payload.title,
    issueUrl: payload.issueUrl ?? null,
    source: payload.source ?? "manual",
    triageSummary: payload.triageSummary ?? null,
    affectedFiles: [...(payload.affectedFiles ?? [])],
    hints: [...(payload.hints ?? [])],
    riskOverride: payload.riskOverride ?? null,
    autoDispatchBuild: payload.autoDispatchBuild ?? true,
  };
};

const outerLoopSpec = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: SpecPayload,
    returns: SpecWorkflowResult,
    triggers: [
      webhook("spec-request", {
        key: (request) => {
          const parsed = safeJsonParse(request.body);
          const reqKey = asString(parsed?.requestKey);
          return reqKey !== null ? `spec:${sanitizeKey(reqKey)}` : undefined;
        },
      }) as never,
    ],
    asks: {
      "spec-approval": "Approve outer-loop spec and validation contract?",
    },
  },
  Effect.fn(function* (payload, run) {
    const input = yield* step(
      "normalize-spec-input",
      { returns: NormalizedSpecInput },
      Effect.sync(() => normalizeSpecPayload(payload, run.id)),
    );

    yield* title(`Spec: ${input.title}`);
    yield* tags(["hippo", "spec", input.source]);
    if (isHttpUrl(input.issueUrl)) {
      yield* subject(input.issueUrl);
    }

    const config = yield* step(
      "load-repo-config",
      { returns: LoadedSpecConfig },
      Effect.gen(function* () {
        const candidates = [...(input.projectHint !== null ? [input.projectHint] : []), "default"];
        let rawConfig: Record<string, Schema.Json> | undefined;
        for (const candidate of candidates) {
          const found = yield* store.entry(`hippo:config:${candidate}`, RepoConfigStoreSchema).get;
          if (Option.isSome(found)) {
            rawConfig = found.value;
            break;
          }
        }
        return {
          project: asString(rawConfig?.project) ?? input.projectHint ?? "default",
          environment:
            input.environmentHint ??
            asString(rawConfig?.architectEnvironment) ??
            asString(rawConfig?.environment),
          architectModel: parseModelSpec(rawConfig?.architectModel ?? rawConfig?.plannerModel),
          baseBranch: asString(rawConfig?.baseBranch) ?? "main",
        };
      }),
    );

    let trackerContext = "";
    if (isTrackerIssueUrl(input.issueUrl)) {
      const issueDetail = yield* step.try(
        "read-issue-context",
        { returns: Schema.Struct({ body: Schema.String, comments: Schema.Array(Schema.String) }) },
        issues.read({ project: config.project, url: input.issueUrl }).pipe(
          Effect.map((detail) => ({
            body: detail.body,
            comments: detail.comments
              .slice(0, 12)
              .map((c) => `${c.author?.login ?? "user"}: ${c.body}`),
          })),
        ),
      );
      if (issueDetail.outcome === "done") {
        trackerContext = [
          "Issue tracker body:",
          issueDetail.value.body,
          ...(issueDetail.value.comments.length > 0
            ? ["Issue comments:", ...issueDetail.value.comments]
            : []),
        ].join("\n\n");
      }
    }

    const drafted = yield* agent("gather-and-spec", {
      project: config.project,
      ...(config.environment !== null ? { environment: config.environment } : {}),
      ...(config.architectModel !== null ? { model: config.architectModel } : {}),
      ...(isTrackerIssueUrl(input.issueUrl)
        ? { issue: { project: config.project, url: input.issueUrl } }
        : {}),
      runtimeMode: "approval-required",
      interactionMode: "plan",
      timeout: "45 minutes",
      brief: [
        "You are the Hippo Outer-Loop Architect.",
        "Gather all messy repository, issue, doc, and architecture context OUTSIDE the builder's context window.",
        "Follow pstack /shape and /plan discipline: do NOT write application code or edit files.",
        "",
        `Base branch: ${config.baseBranch}`,
        `Request title: ${input.title}`,
        `Source: ${input.source}`,
        ...(input.issueUrl !== null ? [`Issue URL: ${input.issueUrl}`] : []),
        ...(input.triageSummary !== null ? [`Triage summary:\n${input.triageSummary}`] : []),
        ...(input.affectedFiles.length > 0
          ? [`Candidate files:\n${input.affectedFiles.map((f) => `- ${f}`).join("\n")}`]
          : []),
        ...(input.hints.length > 0
          ? [`Initial hints:\n${input.hints.map((h) => `- ${h}`).join("\n")}`]
          : []),
        "",
        "Raw request description:",
        input.description,
        ...(trackerContext !== "" ? ["", trackerContext] : []),
        "",
        "Your deliverable:",
        "1. Read relevant repo docs, contracts, existing implementations, tests, and verification skills.",
        "2. Distill the messy context into:",
        "   - specMarkdown: concise engineering specification with architecture decisions, invariants, and edge cases.",
        "   - validationContract: pre-code testable assertions (id, assertion, verificationMethod, expectedOutcome) that a verifier can later prove end-to-end.",
        "   - cleanBuilderBrief: self-contained, crisp instructions for the inner-loop builder (exact files to change, contracts to honor, checks to run, zero noisy context).",
        "   - riskLevel: low | medium | high (consider auth, data migrations, billing, public APIs, security, concurrency, or multi-package surface).",
        "   - riskRationale, targetFiles, and outOfScope (explicit non-goals to prevent scope creep).",
      ].join("\n"),
      returns: SpecOutput,
    });

    let activeSpec = drafted.value;
    const effectiveRisk =
      input.riskOverride === "high"
        ? "high"
        : input.riskOverride === "medium" && activeSpec.riskLevel === "low"
          ? "medium"
          : activeSpec.riskLevel;
    activeSpec = { ...activeSpec, riskLevel: effectiveRisk };

    yield* step(
      "save-draft-spec",
      { returns: Schema.Void },
      Effect.flatMap(
        Effect.clockWith((clock) => clock.currentTimeMillis),
        (createdAtMs) =>
          store.entry(`hippo:spec:${input.requestKey}`, StoredSpecRecord).set({
            requestKey: input.requestKey,
            runId: run.id,
            project: config.project,
            title: input.title,
            specMarkdown: activeSpec.specMarkdown,
            validationContract: activeSpec.validationContract,
            cleanBuilderBrief: activeSpec.cleanBuilderBrief,
            riskLevel: activeSpec.riskLevel,
            targetFiles: activeSpec.targetFiles,
            outOfScope: activeSpec.outOfScope,
            approvedBy: null,
            createdAtMs,
          }),
      ),
    );

    let approvedByHuman = false;
    if (activeSpec.riskLevel === "medium" || activeSpec.riskLevel === "high") {
      const answer = yield* ask("approve-spec", {
        kind: "spec-approval",
        title: `Approve ${activeSpec.riskLevel}-risk spec: ${input.title}`,
        choices: [
          {
            value: "approve",
            description: "Approve spec and dispatch clean brief to inner-loop builder",
          },
          {
            value: "trim-scope",
            description: "Trim or adjust spec using my instructions",
            requireReason: true,
          },
          {
            value: "reject",
            description: "Reject spec and stop without building",
            requireReason: true,
          },
        ],
        data: {
          requestKey: input.requestKey,
          riskLevel: activeSpec.riskLevel,
          riskRationale: activeSpec.riskRationale,
          targetFiles: activeSpec.targetFiles,
          outOfScope: activeSpec.outOfScope,
          validationContract: activeSpec.validationContract,
          specMarkdown: activeSpec.specMarkdown.slice(0, 6000),
        },
        ...(isHttpUrl(input.issueUrl)
          ? { links: [{ label: "Source issue", url: input.issueUrl }] }
          : {}),
        timeout: "3 days",
      });

      if (Option.isNone(answer) || answer.value.choice === "reject") {
        const why = Option.isNone(answer)
          ? "Spec approval timed out"
          : `Spec rejected: ${answer.value.reason ?? "no reason given"}`;
        return yield* stop(why);
      }

      if (answer.value.choice === "trim-scope") {
        const trimmed = yield* agent("trim-spec", {
          thread: drafted.thread,
          timeout: "25 minutes",
          brief: [
            "A human lead asked to trim or revise the spec before building.",
            `Lead guidance: ${answer.value.reason ?? ""}`,
            "Update specMarkdown, validationContract, cleanBuilderBrief, riskLevel, riskRationale, targetFiles, and outOfScope accordingly.",
          ].join("\n\n"),
          returns: SpecOutput,
        });
        activeSpec = trimmed.value;
        yield* step(
          "save-trimmed-spec",
          { returns: Schema.Void },
          Effect.flatMap(
            Effect.clockWith((clock) => clock.currentTimeMillis),
            (createdAtMs) =>
              store.entry(`hippo:spec:${input.requestKey}`, StoredSpecRecord).set({
                requestKey: input.requestKey,
                runId: run.id,
                project: config.project,
                title: input.title,
                specMarkdown: activeSpec.specMarkdown,
                validationContract: activeSpec.validationContract,
                cleanBuilderBrief: activeSpec.cleanBuilderBrief,
                riskLevel: activeSpec.riskLevel,
                targetFiles: activeSpec.targetFiles,
                outOfScope: activeSpec.outOfScope,
                approvedBy: answer.value.answeredBy ?? "human",
                createdAtMs,
              }),
          ),
        );
      } else {
        approvedByHuman = true;
        yield* step(
          "mark-spec-approved",
          { returns: Schema.Void },
          store
            .entry(`hippo:spec:${input.requestKey}`, StoredSpecRecord)
            .update((current) =>
              Option.isSome(current)
                ? { ...current.value, approvedBy: answer.value.answeredBy ?? "human" }
                : undefined,
            )
            .pipe(Effect.asVoid),
        );
      }
      approvedByHuman = true;
    }

    const dispatch = yield* step(
      "dispatch-inner-loop",
      {
        returns: Schema.Struct({
          dispatched: Schema.Boolean,
          dispatchedRunId: Schema.NullOr(Schema.String),
          dispatchError: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        if (!input.autoDispatchBuild) {
          return {
            dispatched: false,
            dispatchedRunId: null,
            dispatchError: null,
          };
        }
        return yield* start(
          INNER_LOOP_REF,
          {
            project: config.project,
            requestKey: input.requestKey,
            title: input.title,
            cleanBuilderBrief: activeSpec.cleanBuilderBrief,
            specMarkdown: activeSpec.specMarkdown,
            validationContract: activeSpec.validationContract,
            ...(input.issueUrl !== null ? { issueUrl: input.issueUrl } : {}),
            baseBranch: config.baseBranch,
            targetFiles: activeSpec.targetFiles,
            riskLevel: activeSpec.riskLevel,
          },
          {
            key: `build:${input.requestKey}`,
            ...(isHttpUrl(input.issueUrl) ? { subject: input.issueUrl } : {}),
          },
        ).pipe(
          Effect.map((res) => ({
            dispatched: true,
            dispatchedRunId: res.runId,
            dispatchError: null as string | null,
          })),
          Effect.catch((error) =>
            Effect.succeed({
              dispatched: false,
              dispatchedRunId: null as string | null,
              dispatchError: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }),
    );

    return {
      requestKey: input.requestKey,
      riskLevel: activeSpec.riskLevel,
      approvedByHuman,
      validationContractCount: activeSpec.validationContract.length,
      dispatched: dispatch.dispatched,
      dispatchedRunId: dispatch.dispatchedRunId,
      dispatchError: dispatch.dispatchError,
      specMarkdown: activeSpec.specMarkdown,
      cleanBuilderBrief: activeSpec.cleanBuilderBrief,
      validationContract: activeSpec.validationContract,
    };
  }),
);

export default [outerLoopSpec];
