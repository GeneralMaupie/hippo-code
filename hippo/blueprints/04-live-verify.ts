const { workflow, agent, step, ask, stop, store, start, title, tags, subject, pullRequests } = T3;

const WORKFLOW_NAME = "hippo-live-verify";
const REVIEW_REF = { name: "hippo-adversarial-review-babysit", version: 1 } as never;

const ValidationContractItem = Schema.Struct({
  id: Schema.String,
  assertion: Schema.String,
  verificationMethod: Schema.String,
  expectedOutcome: Schema.String,
});

const LiveVerifyPayload = Schema.Struct({
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  prUrl: Schema.String,
  branch: Schema.String,
  baseBranch: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  requestKey: Schema.optional(Schema.String),
  issueUrl: Schema.optional(Schema.String),
  builderModelId: Schema.optional(Schema.String),
  validationContract: Schema.optional(Schema.Array(ValidationContractItem)),
  autoReview: Schema.optional(Schema.Boolean),
});

const RepoConfigStoreSchema = Schema.Record(Schema.String, Schema.Json);

const LoadedVerifyConfig = Schema.Struct({
  project: Schema.String,
  environment: Schema.NullOr(Schema.String),
  verifierModel: Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  baseBranch: Schema.String,
  verificationSkillPath: Schema.NullOr(Schema.String),
  featureMapPath: Schema.NullOr(Schema.String),
});

const VerifyLeaseRecord = Schema.Struct({
  runId: Schema.String,
  project: Schema.String,
  prUrl: Schema.String,
  branch: Schema.String,
  acquiredAtMs: Schema.Number,
});

const VerifyStatusRecord = Schema.Struct({
  runId: Schema.String,
  prUrl: Schema.String,
  branch: Schema.String,
  state: Schema.String,
  outcome: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number,
});

const PrereqCheckOutput = Schema.Struct({
  branchCheckedOut: Schema.Boolean,
  headSha: Schema.NullOr(Schema.String),
  verificationSkillFound: Schema.Boolean,
  verificationSkillPaths: Schema.Array(Schema.String),
  featureMapFound: Schema.Boolean,
  featureMapPaths: Schema.Array(Schema.String),
  notes: Schema.String,
});

const VerificationCheckOutput = Schema.Struct({
  name: Schema.String,
  passed: Schema.Boolean,
  detail: Schema.NullOr(Schema.String),
});

const LiveVerifyAgentOutput = Schema.Struct({
  summary: Schema.String,
  passed: Schema.Boolean,
  checks: Schema.Array(VerificationCheckOutput),
  screenshotPaths: Schema.Array(Schema.String),
  logExcerpt: Schema.NullOr(Schema.String),
  evidenceRecordId: Schema.NullOr(Schema.String),
});

const VerificationArtifactCheck = Schema.Struct({
  name: Schema.String,
  passed: Schema.Boolean,
  detail: Schema.optional(Schema.String),
});

const VerificationArtifactRecord = Schema.Struct({
  id: Schema.String,
  runId: Schema.String,
  botId: Schema.optional(Schema.String),
  summary: Schema.String,
  passed: Schema.Boolean,
  checks: Schema.Array(VerificationArtifactCheck),
  screenshotPaths: Schema.Array(Schema.String),
  logExcerpt: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.String),
  createdAt: Schema.String,
});

const LiveVerifyResult = Schema.Struct({
  artifactId: Schema.String,
  prUrl: Schema.String,
  branch: Schema.String,
  passed: Schema.Boolean,
  reviewDispatched: Schema.Boolean,
  reviewRunId: Schema.NullOr(Schema.String),
  reviewError: Schema.NullOr(Schema.String),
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

const sanitizeKey = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "verify";

const formatEpochIso = (ms: number): string => {
  const wholeMs = Math.trunc(ms);
  const days = Math.floor(wholeMs / 86_400_000);
  let rem = wholeMs - days * 86_400_000;
  const hh = Math.floor(rem / 3_600_000);
  rem -= hh * 3_600_000;
  const mm = Math.floor(rem / 60_000);
  rem -= mm * 60_000;
  const ss = Math.floor(rem / 1_000);
  const mmm = rem - ss * 1_000;
  const z = days + 719_468;
  const era = Math.floor((z >= 0 ? z : z - 146_096) / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1_460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const year = y + (m <= 2 ? 1 : 0);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const p3 = (n: number) => String(n).padStart(3, "0");
  return `${String(year).padStart(4, "0")}-${p2(m)}-${p2(d)}T${p2(hh)}:${p2(mm)}:${p2(ss)}.${p3(mmm)}Z`;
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

const liveVerifyWorkflow = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: LiveVerifyPayload,
    returns: LiveVerifyResult,
    asks: {
      "verification-prereqs": "Missing repo verification skill or feature map",
      "verify-decision": "Live verification failed; choose next action",
    },
    onEnd: Effect.fn("onEnd")(function* (payload, end) {
      const updatedAtMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      yield* store.entry(`hippo:verify:lease:${end.id}`, VerifyLeaseRecord).delete;
      yield* store.entry(`hippo:verify:status:${end.id}`, VerifyStatusRecord).set({
        runId: end.id,
        prUrl: payload.prUrl,
        branch: payload.branch,
        state: "cleaned_up",
        outcome: end.outcome,
        reason: end.reason ?? null,
        updatedAtMs,
      });
    }),
  },
  Effect.fn(function* (payload, run) {
    const label = payload.title ?? payload.branch;
    yield* title(`Verify: ${label}`);
    yield* tags(["hippo", "verify"]);
    if (isHttpUrl(payload.prUrl)) {
      yield* subject(payload.prUrl);
    }

    const config = yield* step(
      "load-repo-config",
      { returns: LoadedVerifyConfig },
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
        return {
          project: asString(rawConfig?.project) ?? payload.project ?? "default",
          environment:
            payload.environment ??
            asString(rawConfig?.verifierEnvironment) ??
            asString(rawConfig?.environment),
          verifierModel: parseModelSpec(rawConfig?.verifierModel),
          baseBranch: payload.baseBranch ?? asString(rawConfig?.baseBranch) ?? "main",
          verificationSkillPath: asString(rawConfig?.verificationSkillPath),
          featureMapPath: asString(rawConfig?.featureMapPath),
        };
      }),
    );

    yield* step(
      "acquire-verify-lease",
      { returns: Schema.Void },
      Effect.gen(function* () {
        const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        yield* Effect.all(
          [
            store.entry(`hippo:verify:lease:${run.id}`, VerifyLeaseRecord).set({
              runId: run.id,
              project: config.project,
              prUrl: payload.prUrl,
              branch: payload.branch,
              acquiredAtMs: nowMs,
            }),
            store.entry(`hippo:verify:status:${run.id}`, VerifyStatusRecord).set({
              runId: run.id,
              prUrl: payload.prUrl,
              branch: payload.branch,
              state: "running",
              outcome: null,
              reason: null,
              updatedAtMs: nowMs,
            }),
          ],
          { discard: true },
        );
      }),
    );

    let prHeadBranch = payload.branch;
    if (isHttpUrl(payload.prUrl)) {
      const prRead = yield* step.try(
        "read-pr-head",
        { returns: Schema.Struct({ headBranch: Schema.String, state: Schema.String }) },
        pullRequests
          .read({ project: config.project, url: payload.prUrl })
          .pipe(Effect.map((d) => ({ headBranch: d.headBranch, state: d.state }))),
      );
      if (prRead.outcome === "done") {
        prHeadBranch = prRead.value.headBranch;
        if (prRead.value.state === "closed") {
          return yield* stop(`PR ${payload.prUrl} is already closed.`);
        }
      }
    }

    const prereqBrief = [
      "You are the Hippo Live Verifier running on an isolated ephemeral verification workspace.",
      "Do NOT edit application source files, commit, or merge.",
      "",
      `Target PR branch: ${prHeadBranch}`,
      `Base branch: ${config.baseBranch}`,
      ...(config.verificationSkillPath !== null
        ? [`Configured verificationSkillPath: ${config.verificationSkillPath}`]
        : []),
      ...(config.featureMapPath !== null
        ? [`Configured featureMapPath: ${config.featureMapPath}`]
        : []),
      "",
      "Tasks:",
      `1. Fetch and check out PR branch '${prHeadBranch}' cleanly (for example: git fetch origin ${prHeadBranch} && git checkout ${prHeadBranch}).`,
      "2. Check if the repository contains BOTH:",
      "   a) A repo verification skill (e.g., .agents/skills/*/SKILL.md or .claude/skills/*/SKILL.md describing how to boot and verify the running app, or configured verificationSkillPath).",
      "   b) A feature map (e.g., docs/feature-map.md, FEATURE_MAP.md, .hippo/feature-map.md, or configured featureMapPath).",
      "3. Report exact found paths cleanly. Fail closed: NEVER invent or assume missing verification skills or feature maps.",
    ].join("\n");

    const prereqs = yield* agent("check-verification-prereqs", {
      project: config.project,
      ...(config.environment !== null ? { environment: config.environment } : {}),
      ...(config.verifierModel !== null ? { model: config.verifierModel } : {}),
      workspace: {
        type: "worktree",
        baseRef: `origin/${config.baseBranch}`,
        startFromOrigin: true,
      },
      runtimeMode: "full-access",
      timeout: "15 minutes",
      brief: prereqBrief,
      returns: PrereqCheckOutput,
    });

    let activePrereqs = prereqs.value;
    if (!activePrereqs.verificationSkillFound || !activePrereqs.featureMapFound) {
      const answer = yield* ask("missing-verification-assets", {
        kind: "verification-prereqs",
        title: `Fail-closed: missing verification skill or feature map for ${config.project}`,
        choices: [
          {
            value: "retry-check",
            description: "I ran /create-verification-skill and added the feature map; re-check now",
          },
          {
            value: "abort",
            description: "Stop verification until prerequisites are committed",
            requireReason: true,
          },
        ],
        data: {
          project: config.project,
          prUrl: payload.prUrl,
          branch: prHeadBranch,
          verificationSkillFound: activePrereqs.verificationSkillFound,
          featureMapFound: activePrereqs.featureMapFound,
          instructions:
            "Run /create-verification-skill in the target repository to generate its verification skill and feature map (e.g. docs/feature-map.md or .hippo/feature-map.md), push to the branch or main, then select retry-check.",
        },
        ...(isHttpUrl(payload.prUrl)
          ? { links: [{ label: "Pull Request", url: payload.prUrl }] }
          : {}),
        timeout: "3 days",
      });

      if (Option.isNone(answer) || answer.value.choice !== "retry-check") {
        const why = Option.isNone(answer)
          ? "Verification failed closed: missing verification skill or feature map (timed out)."
          : `Verification failed closed: ${answer.value.reason ?? "missing verification prerequisites"}. Run /create-verification-skill first.`;
        return yield* stop(why);
      }

      const recheck = yield* agent("recheck-verification-prereqs", {
        thread: prereqs.thread,
        timeout: "10 minutes",
        brief: [
          `Pull latest changes on branch '${prHeadBranch}' and re-check for the repo verification skill and feature map.`,
          "Report exact paths found.",
        ].join("\n"),
        returns: PrereqCheckOutput,
      });
      activePrereqs = recheck.value;
      if (!activePrereqs.verificationSkillFound || !activePrereqs.featureMapFound) {
        return yield* stop(
          "Verification failed closed: verification skill or feature map is still missing after /create-verification-skill re-check.",
        );
      }
    }

    const contract = payload.validationContract ?? [];
    const contractBlock =
      contract.length > 0
        ? contract.map(
            (item) =>
              `- [${item.id}] (${item.verificationMethod}) ${item.assertion} -> Expected: ${item.expectedOutcome}`,
          )
        : [
            `- [smoke-1] (live-browser) Exercise the primary user flow changed on ${prHeadBranch} -> Expected: Live app loads cleanly with zero console/server errors and matches PR intent.`,
          ];

    const verificationRun = yield* agent("exercise-live-product", {
      thread: prereqs.thread,
      timeout: "60 minutes",
      brief: [
        "All verification prerequisites are present. Now exercise the LIVE running product and browser end-to-end.",
        `Branch: ${prHeadBranch}`,
        `PR URL: ${payload.prUrl}`,
        `Verification skills: ${activePrereqs.verificationSkillPaths.join(", ")}`,
        `Feature maps: ${activePrereqs.featureMapPaths.join(", ")}`,
        "",
        "Validation Contract Assertions to verify against the live app:",
        ...contractBlock,
        "",
        "Instructions:",
        "1. Follow the repo verification skill to boot the live app/server and headless browser against isolated state.",
        "2. Exercise EVERY validation contract assertion above on the live running product (and browser UI where applicable).",
        `3. Capture screenshots and log excerpts into evidence/${run.id}/ (and call hippo_evidence_record if that MCP tool is available in this VM).`,
        "4. Stop any background dev servers or browser processes you spawned before finishing.",
        "5. Report honest pass/fail per check (never fake passing checks), screenshotPaths, logExcerpt, and summary.",
      ].join("\n"),
      returns: LiveVerifyAgentOutput,
    });

    const artifact = yield* step(
      "record-verification-artifact",
      { returns: VerificationArtifactRecord },
      Effect.gen(function* () {
        const createdAt = formatEpochIso(
          yield* Effect.clockWith((clock) => clock.currentTimeMillis),
        );
        const artifactId = verificationRun.value.evidenceRecordId ?? `art-${run.id}`;
        const checks = verificationRun.value.checks.map((c) => ({
          name: c.name,
          passed: c.passed,
          ...(c.detail !== null ? { detail: c.detail } : {}),
        }));
        const record: typeof VerificationArtifactRecord.Type = {
          id: artifactId,
          runId: run.id,
          botId: "live-verifier",
          summary: verificationRun.value.summary,
          passed: verificationRun.value.passed,
          checks,
          screenshotPaths: verificationRun.value.screenshotPaths,
          ...(verificationRun.value.logExcerpt !== null
            ? { logExcerpt: verificationRun.value.logExcerpt }
            : {}),
          ...(isHttpUrl(payload.prUrl) ? { prUrl: payload.prUrl } : {}),
          createdAt,
        };
        const prStoreKey = sanitizeKey(payload.prUrl);
        yield* store.entry(`hippo:evidence:${run.id}`, VerificationArtifactRecord).set(record);
        yield* store
          .entry(`hippo:pr:evidence:${prStoreKey}`, VerificationArtifactRecord)
          .set(record);
        return record;
      }),
    );

    if (isHttpUrl(payload.prUrl)) {
      const checkLines = artifact.checks.map(
        (c) =>
          `- ${c.passed ? "PASS" : "FAIL"} **${c.name}**${c.detail !== undefined ? `: ${c.detail}` : ""}`,
      );
      const commentBody = [
        `### Hippo Live Verification (${artifact.passed ? "PASSED" : "FAILED"})`,
        "",
        artifact.summary,
        "",
        ...(checkLines.length > 0 ? ["Checks:", ...checkLines, ""] : []),
        ...(artifact.screenshotPaths.length > 0
          ? ["Evidence artifacts:", ...artifact.screenshotPaths.map((p) => `- \`${p}\``), ""]
          : []),
        `Artifact ID: \`${artifact.id}\` | Run: \`${run.id}\``,
      ].join("\n");

      yield* step.try(
        "comment-pr-evidence",
        { returns: Schema.Void },
        pullRequests.comment({ project: config.project, url: payload.prUrl }, commentBody),
      );
    }

    if (!artifact.passed) {
      const decision = yield* ask("verify-failed-decision", {
        kind: "verify-decision",
        title: `Live verification failed for ${label}`,
        choices: [
          {
            value: "send-to-review-anyway",
            description: "Hand off to adversarial reviewer with failing evidence attached",
            requireReason: true,
          },
          {
            value: "stop",
            description: "Stop pipeline until builder fixes failing verification checks",
            requireReason: true,
          },
        ],
        data: {
          artifactId: artifact.id,
          prUrl: payload.prUrl,
          branch: prHeadBranch,
          summary: artifact.summary,
          checks: artifact.checks.map((c) => ({
            name: c.name,
            passed: c.passed,
            detail: c.detail ?? null,
          })),
          screenshotPaths: artifact.screenshotPaths,
        },
        ...(isHttpUrl(payload.prUrl)
          ? { links: [{ label: "Pull Request", url: payload.prUrl }] }
          : {}),
        timeout: "3 days",
      });

      if (Option.isNone(decision) || decision.value.choice !== "send-to-review-anyway") {
        const why = Option.isNone(decision)
          ? `Live verification failed and decision timed out: ${artifact.summary}`
          : `Live verification failed (${decision.value.reason ?? "stopped"}): ${artifact.summary}`;
        return yield* stop(why);
      }
    }

    const reviewDispatch = yield* step(
      "dispatch-adversarial-review",
      {
        returns: Schema.Struct({
          reviewDispatched: Schema.Boolean,
          reviewRunId: Schema.NullOr(Schema.String),
          reviewError: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        if (payload.autoReview === false || !isHttpUrl(payload.prUrl)) {
          return {
            reviewDispatched: false,
            reviewRunId: null,
            reviewError: null,
          };
        }
        const keyBase = sanitizeKey(payload.requestKey ?? payload.prUrl);
        return yield* start(
          REVIEW_REF,
          {
            project: config.project,
            prUrl: payload.prUrl,
            branch: prHeadBranch,
            baseBranch: config.baseBranch,
            title: payload.title ?? prHeadBranch,
            validationContract: payload.validationContract ?? [],
            verificationSummary: artifact.summary,
            verificationPassed: artifact.passed,
            verificationArtifactId: artifact.id,
            ...(payload.builderModelId !== undefined
              ? { builderModelId: payload.builderModelId }
              : {}),
            ...(payload.requestKey !== undefined ? { requestKey: payload.requestKey } : {}),
            ...(payload.issueUrl !== undefined ? { issueUrl: payload.issueUrl } : {}),
          },
          {
            key: `review:${keyBase}:${run.id.slice(-8)}`,
            subject: payload.prUrl,
          },
        ).pipe(
          Effect.map((res) => ({
            reviewDispatched: true,
            reviewRunId: res.runId,
            reviewError: null as string | null,
          })),
          Effect.catch((error) =>
            Effect.succeed({
              reviewDispatched: false,
              reviewRunId: null as string | null,
              reviewError: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }),
    );

    return {
      artifactId: artifact.id,
      prUrl: payload.prUrl,
      branch: prHeadBranch,
      passed: artifact.passed,
      reviewDispatched: reviewDispatch.reviewDispatched,
      reviewRunId: reviewDispatch.reviewRunId,
      reviewError: reviewDispatch.reviewError,
      summary: artifact.summary,
    };
  }),
);

export default [liveVerifyWorkflow];
