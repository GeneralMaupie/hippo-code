const {
  workflow,
  agent,
  step,
  ask,
  skip,
  store,
  start,
  title,
  tags,
  subject,
  webhook,
  issues,
  WebhookRequest,
  Issue,
} = T3;

const WORKFLOW_NAME = "hippo-benny-triage";
const OUTER_LOOP_REF = { name: "hippo-outer-loop-spec", version: 1 } as never;
const INNER_LOOP_REF = { name: "hippo-inner-loop-build", version: 1 } as never;
const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;

const TriageManualPayload = Schema.Struct({
  source: Schema.optional(Schema.Literals(["slack", "linear", "issue", "manual"])),
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  title: Schema.String,
  body: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  severity: Schema.optional(Schema.String),
  autoDispatch: Schema.optional(Schema.Boolean),
});

const TriagePayload = Schema.Union([WebhookRequest, Issue, TriageManualPayload]);

const NormalizedEvent = Schema.Struct({
  ignoreReason: Schema.NullOr(Schema.String),
  source: Schema.Literals(["slack", "linear", "issue", "manual"]),
  dedupeKey: Schema.String,
  projectHint: Schema.NullOr(Schema.String),
  environmentHint: Schema.NullOr(Schema.String),
  title: Schema.String,
  body: Schema.String,
  url: Schema.NullOr(Schema.String),
  isTrackerIssue: Schema.Boolean,
  isHttpUrl: Schema.Boolean,
  autoDispatch: Schema.Boolean,
  rawIssue: Schema.NullOr(Issue),
});

const SeenRecord = Schema.Struct({
  firstSeenAtMs: Schema.Number,
  lastSeenAtMs: Schema.Number,
  runId: Schema.String,
  source: Schema.String,
  status: Schema.String,
  route: Schema.NullOr(Schema.String),
});

const RepoConfigStoreSchema = Schema.Record(Schema.String, Schema.Json);

const LoadedConfig = Schema.Struct({
  project: Schema.String,
  environment: Schema.NullOr(Schema.String),
  triageModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  baseBranch: Schema.String,
  autoDispatch: Schema.Boolean,
});

const InvestigationOutput = Schema.Struct({
  status: Schema.Literals([
    "already_fixed",
    "not_reproducible",
    "ambiguous_product",
    "small_clear_bug",
    "complex_or_feature",
  ]),
  rootCause: Schema.String,
  evidence: Schema.Array(Schema.String),
  fixHint: Schema.String,
  affectedFiles: Schema.Array(Schema.String),
  suggestedAcceptanceCriteria: Schema.Array(Schema.String),
  questionForHuman: Schema.NullOr(Schema.String),
  riskLevel: Schema.Literals(["low", "medium", "high"]),
});

const TriageResult = Schema.Struct({
  route: Schema.Literals(["inner-loop-build", "outer-loop-spec"]),
  dedupeKey: Schema.String,
  status: Schema.String,
  dispatched: Schema.Boolean,
  dispatchedRunId: Schema.NullOr(Schema.String),
  dispatchError: Schema.NullOr(Schema.String),
  summary: Schema.String,
});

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
    .slice(0, 120) || "unknown";

const hashText = (text: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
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

const webhookKey = (source: "slack" | "linear") => (request: typeof WebhookRequest.Type) => {
  const delivery =
    request.headers["linear-delivery"] ??
    request.headers["webhook-id"] ??
    request.headers["idempotency-key"] ??
    request.headers["x-delivery-id"];
  if (typeof delivery === "string" && delivery.trim() !== "") {
    return `${source}:${delivery.trim()}`;
  }
  const parsed = safeJsonParse(request.body);
  if (parsed !== null) {
    const eventId =
      typeof parsed.event_id === "string"
        ? parsed.event_id
        : typeof parsed.webhookId === "string"
          ? parsed.webhookId
          : typeof parsed.id === "string"
            ? parsed.id
            : undefined;
    if (eventId !== undefined && eventId.trim() !== "") {
      return `${source}:${eventId.trim()}`;
    }
  }
  return undefined;
};

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const normalizePayload = (payload: typeof TriagePayload.Type): typeof NormalizedEvent.Type => {
  if ("method" in payload && "headers" in payload && "body" in payload) {
    const json = safeJsonParse(payload.body);
    if (json !== null && json.type === "url_verification") {
      return {
        ignoreReason: "Slack URL verification handshake",
        source: "slack",
        dedupeKey: `slack-verify-${hashText(payload.body)}`,
        projectHint: null,
        environmentHint: null,
        title: "URL verification",
        body: "",
        url: null,
        isTrackerIssue: false,
        isHttpUrl: false,
        autoDispatch: true,
        rawIssue: null,
      };
    }

    const isLinear =
      typeof payload.headers["linear-delivery"] === "string" ||
      typeof payload.headers["linear-event"] === "string" ||
      (json !== null && typeof json.organizationId === "string" && typeof json.type === "string");

    if (isLinear) {
      const action = asString(json?.action);
      const eventType = asString(json?.type);
      const data =
        json !== null && typeof json.data === "object" && json.data !== null
          ? (json.data as Record<string, unknown>)
          : {};
      if (eventType !== null && eventType !== "Issue" && eventType !== "Comment") {
        return {
          ignoreReason: `Ignored Linear event type: ${eventType}`,
          source: "linear",
          dedupeKey: `linear-${hashText(payload.body)}`,
          projectHint: null,
          environmentHint: null,
          title: eventType,
          body: "",
          url: null,
          isTrackerIssue: false,
          isHttpUrl: false,
          autoDispatch: true,
          rawIssue: null,
        };
      }
      if (action === "remove") {
        return {
          ignoreReason: "Ignored Linear issue removal event",
          source: "linear",
          dedupeKey: `linear-remove-${hashText(payload.body)}`,
          projectHint: null,
          environmentHint: null,
          title: "Removed",
          body: "",
          url: null,
          isTrackerIssue: false,
          isHttpUrl: false,
          autoDispatch: true,
          rawIssue: null,
        };
      }
      const identifier = asString(data.identifier) ?? asString(data.id);
      const itemTitle =
        asString(data.title) ??
        (eventType === "Comment" ? "Linear comment bug report" : "Linear bug report");
      const itemBody = asString(data.description) ?? asString(data.body) ?? payload.body;
      const itemUrl = asString(json?.url) ?? asString(data.url);
      const projectHint =
        asString(json?.project) ??
        asString(data.projectId) ??
        asString(data.teamKey) ??
        asString(payload.headers["x-hippo-project"]);
      const rawKey = identifier ?? (itemUrl !== null ? itemUrl : hashText(itemTitle + itemBody));
      return {
        ignoreReason: null,
        source: "linear",
        dedupeKey: `linear-${sanitizeKey(rawKey)}`,
        projectHint,
        environmentHint: asString(payload.headers["x-hippo-environment"]),
        title: identifier !== null ? `${identifier}: ${itemTitle}` : itemTitle,
        body: itemBody,
        url: itemUrl,
        isTrackerIssue: isTrackerIssueUrl(itemUrl),
        isHttpUrl: isHttpUrl(itemUrl),
        autoDispatch: true,
        rawIssue: null,
      };
    }

    const slackEvent =
      json !== null && typeof json.event === "object" && json.event !== null
        ? (json.event as Record<string, unknown>)
        : (json ?? {});
    if (slackEvent.subtype === "bot_message" || slackEvent.bot_id !== undefined) {
      return {
        ignoreReason: "Ignored bot message from Slack",
        source: "slack",
        dedupeKey: `slack-bot-${hashText(payload.body)}`,
        projectHint: null,
        environmentHint: null,
        title: "Bot message",
        body: "",
        url: null,
        isTrackerIssue: false,
        isHttpUrl: false,
        autoDispatch: true,
        rawIssue: null,
      };
    }
    const text =
      asString(slackEvent.text) ?? asString(json?.text) ?? asString(json?.message) ?? payload.body;
    const firstLine = text.split(/\r?\n/, 1)[0]?.trim() || "Slack bug report";
    const channel = asString(slackEvent.channel) ?? asString(json?.channel_id);
    const ts =
      asString(slackEvent.thread_ts) ?? asString(slackEvent.ts) ?? asString(json?.event_id);
    const slackUrl = asString(slackEvent.permalink) ?? asString(json?.response_url);
    const dedupeRaw =
      channel !== null && ts !== null ? `${channel}-${ts}` : hashText(firstLine + text);
    return {
      ignoreReason: text.trim() === "" ? "Empty Slack payload" : null,
      source: "slack",
      dedupeKey: `slack-${sanitizeKey(dedupeRaw)}`,
      projectHint: asString(json?.project) ?? asString(payload.headers["x-hippo-project"]),
      environmentHint:
        asString(json?.environment) ?? asString(payload.headers["x-hippo-environment"]),
      title: firstLine.slice(0, 140),
      body: text,
      url: slackUrl,
      isTrackerIssue: isTrackerIssueUrl(slackUrl),
      isHttpUrl: isHttpUrl(slackUrl),
      autoDispatch: true,
      rawIssue: null,
    };
  }

  if ("tracker" in payload && "scope" in payload && "displayKey" in payload) {
    const keyBase = `${payload.tracker}-${payload.scope}-${payload.key}`;
    return {
      ignoreReason: null,
      source: "issue",
      dedupeKey: `issue-${sanitizeKey(keyBase)}`,
      projectHint: payload.projectId,
      environmentHint: null,
      title: `${payload.displayKey} ${payload.title}`,
      body: payload.title,
      url: payload.url,
      isTrackerIssue: true,
      isHttpUrl: isHttpUrl(payload.url),
      autoDispatch: true,
      rawIssue: payload,
    };
  }

  const manualUrl = payload.url ?? null;
  const dedupeBase =
    payload.key ??
    (manualUrl !== null
      ? manualUrl
      : `${payload.title}-${hashText(payload.body ?? payload.title)}`);
  return {
    ignoreReason: null,
    source: payload.source ?? "manual",
    dedupeKey: `${payload.source ?? "manual"}-${sanitizeKey(dedupeBase)}`,
    projectHint: payload.project ?? null,
    environmentHint: payload.environment ?? null,
    title: payload.title,
    body: payload.body ?? payload.title,
    url: manualUrl,
    isTrackerIssue: isTrackerIssueUrl(manualUrl),
    isHttpUrl: isHttpUrl(manualUrl),
    autoDispatch: payload.autoDispatch ?? true,
    rawIssue: null,
  };
};

const triageWorkflow = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: TriagePayload,
    returns: TriageResult,
    triggers: [
      webhook("slack-bug", { key: webhookKey("slack") }) as never,
      webhook("linear", { key: webhookKey("linear") }) as never,
    ],
    asks: {
      triage: "Needs human triage decision",
    },
  },
  Effect.fn(function* (payload, run) {
    const event = yield* step(
      "normalize-triage-event",
      { returns: NormalizedEvent },
      Effect.sync(() => normalizePayload(payload)),
    );
    if (event.ignoreReason !== null) {
      return yield* skip(event.ignoreReason);
    }

    yield* title(`Triage: ${event.title}`);
    yield* tags(["hippo", "triage", event.source]);
    if (event.rawIssue !== null) {
      yield* subject(event.rawIssue);
    } else if (event.isHttpUrl && event.url !== null) {
      yield* subject(event.url);
    }

    const dedupeCheck = yield* step(
      "dedupe-check",
      {
        returns: Schema.Struct({
          duplicate: Schema.Boolean,
          existingRunId: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        const key = `triage:seen:${event.dedupeKey}`;
        const entry = store.entry(key, SeenRecord);
        const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        let duplicate = false;
        let existingRunId: string | null = null;
        yield* entry.update((current) => {
          if (Option.isSome(current)) {
            const seen = current.value;
            if (seen.runId !== run.id && nowMs - seen.lastSeenAtMs < DEDUPE_TTL_MS) {
              duplicate = true;
              existingRunId = seen.runId;
              return { ...seen, lastSeenAtMs: nowMs };
            }
          }
          return {
            firstSeenAtMs: nowMs,
            lastSeenAtMs: nowMs,
            runId: run.id,
            source: event.source,
            status: "triaging",
            route: null,
          };
        });
        return { duplicate, existingRunId };
      }),
    );

    if (dedupeCheck.duplicate) {
      return yield* skip(
        `Duplicate triage event (${event.dedupeKey}), already handled by run ${dedupeCheck.existingRunId ?? "unknown"}`,
      );
    }

    const config = yield* step(
      "load-repo-config",
      { returns: LoadedConfig },
      Effect.gen(function* () {
        const candidates = [...(event.projectHint !== null ? [event.projectHint] : []), "default"];
        let rawConfig: Record<string, Schema.Json> | undefined;
        for (const candidate of candidates) {
          const found = yield* store.entry(`hippo:config:${candidate}`, RepoConfigStoreSchema).get;
          if (Option.isSome(found)) {
            rawConfig = found.value;
            break;
          }
        }
        const project = asString(rawConfig?.project) ?? event.projectHint ?? "default";
        const environment =
          event.environmentHint ??
          asString(rawConfig?.triageEnvironment) ??
          asString(rawConfig?.environment);
        const triageModel = parseModelSpec(rawConfig?.triageModel);
        const baseBranch = asString(rawConfig?.baseBranch) ?? "main";
        const autoDispatch =
          typeof rawConfig?.autoDispatch === "boolean"
            ? rawConfig.autoDispatch
            : event.autoDispatch;
        return {
          project,
          environment,
          triageModel,
          baseBranch,
          autoDispatch,
        };
      }),
    );

    let fullBody = event.body;
    if (event.rawIssue !== null || (event.isTrackerIssue && event.url !== null)) {
      const issueTarget =
        event.rawIssue !== null
          ? event.rawIssue
          : { project: config.project, url: event.url as string };
      const detail = yield* step.try(
        "read-issue-detail",
        { returns: Schema.Struct({ body: Schema.String, comments: Schema.Array(Schema.String) }) },
        issues.read(issueTarget).pipe(
          Effect.map((d) => ({
            body: d.body,
            comments: d.comments.slice(0, 10).map((c) => `${c.author?.login ?? "user"}: ${c.body}`),
          })),
        ),
      );
      if (detail.outcome === "done") {
        fullBody = [
          detail.value.body,
          ...(detail.value.comments.length > 0
            ? ["Recent comments:", ...detail.value.comments]
            : []),
        ]
          .filter((part) => part.trim() !== "")
          .join("\n\n");
      }
    }

    const investigation = yield* agent("investigate-bug", {
      project: config.project,
      ...(config.environment !== null ? { environment: config.environment } : {}),
      ...(config.triageModel !== null ? { model: config.triageModel } : {}),
      ...(event.rawIssue !== null
        ? { issue: event.rawIssue }
        : event.isTrackerIssue && event.url !== null
          ? { issue: { project: config.project, url: event.url } }
          : {}),
      runtimeMode: "approval-required",
      interactionMode: "plan",
      timeout: "30 minutes",
      brief: [
        "You are Benny, the Hippo Software Factory read-only intake & bug triage investigator.",
        "Follow pstack investigation discipline (/why and /how): NEVER modify files, NEVER commit, NEVER push, NEVER mutate external state.",
        "",
        `Target base branch: ${config.baseBranch}`,
        `Incoming title: ${event.title}`,
        `Source: ${event.source}`,
        ...(event.url !== null ? [`Reference URL: ${event.url}`] : []),
        "",
        "Incoming report:",
        fullBody || event.title,
        "",
        "Tasks:",
        "1. Search the codebase and inspect git history / tests / handlers on the default branch to see whether this bug reproduces or is already fixed.",
        "2. Trace the exact root cause (file paths, symbols, line numbers, existing test coverage). Never guess.",
        "3. Classify the report into exactly one status:",
        "   - already_fixed: clearly fixed on main with commit/file/test evidence.",
        "   - not_reproducible: cannot confirm bug from code + report; needs human clarification.",
        "   - ambiguous_product: requires product or design decision rather than a mechanical bug fix.",
        "   - small_clear_bug: isolated, unambiguous bug with clear root cause and low blast radius.",
        "   - complex_or_feature: multi-module change, architectural ambiguity, high risk, or new feature requiring an outer-loop spec.",
        "4. Provide evidence-backed findings, affectedFiles, fixHint, and suggestedAcceptanceCriteria.",
      ].join("\n"),
      returns: InvestigationOutput,
    });

    const finding = investigation.value;
    if (finding.status === "already_fixed") {
      yield* step(
        "mark-seen-already-fixed",
        { returns: Schema.Void },
        store
          .entry(`triage:seen:${event.dedupeKey}`, SeenRecord)
          .update((current) =>
            Option.isSome(current)
              ? { ...current.value, status: "already_fixed", route: "skip" }
              : undefined,
          )
          .pipe(Effect.asVoid),
      );
      if (event.rawIssue !== null || (event.isTrackerIssue && event.url !== null)) {
        const issueTarget =
          event.rawIssue !== null
            ? event.rawIssue
            : { project: config.project, url: event.url as string };
        yield* step.try(
          "comment-already-fixed",
          { returns: Schema.Void },
          issues.comment(
            issueTarget,
            `Hippo Triage: verified as already fixed on \`${config.baseBranch}\`.\n\nRoot cause / evidence:\n${finding.rootCause}\n${finding.evidence.map((item) => `- ${item}`).join("\n")}`,
          ),
        );
      }
      return yield* skip(`Already fixed on ${config.baseBranch}: ${finding.rootCause}`);
    }

    let route: "inner-loop-build" | "outer-loop-spec";
    let humanNote: string | null = null;

    if (finding.status === "ambiguous_product" || finding.status === "not_reproducible") {
      const answer = yield* ask("human-triage", {
        kind: "triage",
        title: `Triage decision needed (${finding.status}): ${event.title}`,
        choices: [
          {
            value: "build-small",
            description: "Clear enough to send directly to inner-loop builder",
          },
          {
            value: "spec-first",
            description: "Send to outer-loop spec architect for design & validation contract",
          },
          {
            value: "close-skip",
            description: "Close / ignore this report",
            requireReason: true,
          },
        ],
        data: {
          dedupeKey: event.dedupeKey,
          source: event.source,
          status: finding.status,
          rootCause: finding.rootCause,
          evidence: finding.evidence,
          affectedFiles: finding.affectedFiles,
          questionForHuman: finding.questionForHuman,
        },
        ...(event.isHttpUrl && event.url !== null
          ? { links: [{ label: "Source report", url: event.url }] }
          : {}),
        timeout: "3 days",
      });

      if (Option.isNone(answer) || answer.value.choice === "close-skip") {
        const reason = Option.isNone(answer)
          ? "Human triage timed out"
          : `Closed during human triage: ${answer.value.reason ?? "no reason given"}`;
        yield* step(
          "mark-seen-skipped",
          { returns: Schema.Void },
          store
            .entry(`triage:seen:${event.dedupeKey}`, SeenRecord)
            .update((current) =>
              Option.isSome(current)
                ? { ...current.value, status: "skipped", route: "skip" }
                : undefined,
            )
            .pipe(Effect.asVoid),
        );
        return yield* skip(reason);
      }

      route = answer.value.choice === "build-small" ? "inner-loop-build" : "outer-loop-spec";
      humanNote = answer.value.reason ?? null;
    } else if (finding.status === "small_clear_bug") {
      route = "inner-loop-build";
    } else {
      route = "outer-loop-spec";
    }

    const handoffKey = `${route === "inner-loop-build" ? "build" : "spec"}:${event.dedupeKey}`;
    const subjectOption =
      event.rawIssue !== null
        ? { subject: event.rawIssue }
        : event.isHttpUrl && event.url !== null
          ? { subject: event.url }
          : {};

    const dispatch = yield* step(
      "record-and-dispatch",
      {
        returns: Schema.Struct({
          dispatched: Schema.Boolean,
          dispatchedRunId: Schema.NullOr(Schema.String),
          dispatchError: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        yield* store
          .entry(`triage:seen:${event.dedupeKey}`, SeenRecord)
          .update((current) =>
            Option.isSome(current) ? { ...current.value, status: "routed", route } : undefined,
          );

        if (!config.autoDispatch) {
          return {
            dispatched: false,
            dispatchedRunId: null,
            dispatchError: null,
          };
        }

        if (route === "inner-loop-build") {
          const cleanBuilderBrief = [
            `Triage Root Cause: ${finding.rootCause}`,
            `Fix Hint: ${finding.fixHint}`,
            ...(humanNote !== null ? [`Human Triage Note: ${humanNote}`] : []),
            "Evidence:",
            ...finding.evidence.map((e) => `- ${e}`),
            "Affected Files:",
            ...finding.affectedFiles.map((f) => `- ${f}`),
          ].join("\n");
          const validationContract = finding.suggestedAcceptanceCriteria.map((criterion, idx) => ({
            id: `triage-ac-${idx + 1}`,
            assertion: criterion,
            verificationMethod: "integration-test",
            expectedOutcome: criterion,
          }));
          const started = yield* start(
            INNER_LOOP_REF,
            {
              project: config.project,
              requestKey: event.dedupeKey,
              title: event.title,
              cleanBuilderBrief,
              validationContract,
              ...(event.url !== null ? { issueUrl: event.url } : {}),
              baseBranch: config.baseBranch,
              targetFiles: finding.affectedFiles,
              riskLevel: finding.riskLevel,
            },
            { key: handoffKey, ...subjectOption },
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
          return started;
        }

        const started = yield* start(
          OUTER_LOOP_REF,
          {
            project: config.project,
            requestKey: event.dedupeKey,
            title: event.title,
            description: fullBody || event.title,
            ...(event.url !== null ? { issueUrl: event.url } : {}),
            source: event.source,
            triageSummary: `${finding.rootCause}\n\nFix hint: ${finding.fixHint}${humanNote !== null ? `\nHuman note: ${humanNote}` : ""}`,
            affectedFiles: finding.affectedFiles,
            hints: finding.suggestedAcceptanceCriteria,
            riskOverride: finding.riskLevel,
          },
          { key: handoffKey, ...subjectOption },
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
        return started;
      }),
    );

    if (
      (event.rawIssue !== null || (event.isTrackerIssue && event.url !== null)) &&
      dispatch.dispatched
    ) {
      const issueTarget =
        event.rawIssue !== null
          ? event.rawIssue
          : { project: config.project, url: event.url as string };
      yield* step.try(
        "comment-routed",
        { returns: Schema.Void },
        issues.comment(
          issueTarget,
          `Hippo Triage routed this report to \`${route}\` (run \`${dispatch.dispatchedRunId ?? "pending"}\`).\n\nRoot cause:\n${finding.rootCause}`,
        ),
      );
    }

    return {
      route,
      dedupeKey: event.dedupeKey,
      status: finding.status,
      dispatched: dispatch.dispatched,
      dispatchedRunId: dispatch.dispatchedRunId,
      dispatchError: dispatch.dispatchError,
      summary: finding.rootCause,
    };
  }),
);

export default [triageWorkflow];
