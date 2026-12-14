const { workflow, agent, step, ask, skip, stop, store, title, tags, subject, pullRequests } = T3;

const WORKFLOW_NAME = "hippo-adversarial-review-babysit";
const DEFAULT_CI_MAX_RETRIES = 4;
const REJECTION_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const TrustLevelSchema = Schema.Literals([
  "observe",
  "draft_verify",
  "ready_babysit",
  "auto_merge",
]);

const MergeMethodSchema = Schema.Literals(["merge", "squash", "rebase", "fast-forward"]);

const ValidationContractItem = Schema.Struct({
  id: Schema.String,
  assertion: Schema.String,
  verificationMethod: Schema.String,
  expectedOutcome: Schema.String,
});

const ReviewBabysitPayload = Schema.Struct({
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  prUrl: Schema.String,
  branch: Schema.optional(Schema.String),
  baseBranch: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  requestKey: Schema.optional(Schema.String),
  issueUrl: Schema.optional(Schema.String),
  builderModelId: Schema.optional(Schema.String),
  validationContract: Schema.optional(Schema.Array(ValidationContractItem)),
  verificationSummary: Schema.optional(Schema.String),
  verificationPassed: Schema.optional(Schema.Boolean),
  verificationArtifactId: Schema.optional(Schema.String),
  trustLevel: Schema.optional(TrustLevelSchema),
});

const RepoConfigStoreSchema = Schema.Record(Schema.String, Schema.Json);

const ModelSpecSchema = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
});

const LoadedReviewConfig = Schema.Struct({
  project: Schema.String,
  environment: Schema.NullOr(Schema.String),
  reviewerModel: Schema.NullOr(ModelSpecSchema),
  fixerModel: Schema.NullOr(ModelSpecSchema),
  builderModelId: Schema.NullOr(Schema.String),
  trustLevel: TrustLevelSchema,
  autoMergePaths: Schema.Array(Schema.String),
  baseBranch: Schema.String,
  mergeMethod: MergeMethodSchema,
  ciMaxRetries: Schema.Number,
});

const CooldownRecord = Schema.Struct({
  prUrl: Schema.String,
  prKey: Schema.String,
  rejectedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  expiresAtIso: Schema.String,
  rejectedBy: Schema.NullOr(Schema.String),
  reason: Schema.String,
});

const ReviewFinding = Schema.Struct({
  severity: Schema.Literals(["critical", "major", "minor"]),
  file: Schema.String,
  symbolOrLine: Schema.String,
  issue: Schema.String,
  evidence: Schema.String,
});

const AdversarialReviewOutput = Schema.Struct({
  verdict: Schema.Literals(["approve", "request_changes"]),
  summary: Schema.String,
  findings: Schema.Array(ReviewFinding),
  changedPaths: Schema.Array(Schema.String),
});

const CiFixOutput = Schema.Struct({
  fixed: Schema.Boolean,
  pushed: Schema.Boolean,
  commitSha: Schema.NullOr(Schema.String),
  summary: Schema.String,
});

const ReviewBabysitResult = Schema.Struct({
  prUrl: Schema.String,
  trustLevel: TrustLevelSchema,
  verdict: Schema.Literals(["approve", "request_changes"]),
  checksStatus: Schema.String,
  ciFixAttempts: Schema.Number,
  merged: Schema.Boolean,
  finalAction: Schema.String,
  distinctReviewerModelUsed: Schema.String,
  summary: Schema.String,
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

const sanitizeKey = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || "pr";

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

const selectDistinctReviewerModel = (
  configuredReviewer: { readonly instanceId: string; readonly model: string } | null,
  builderModelId: string | null,
): { readonly instanceId: string; readonly model: string } => {
  const builderInstance =
    builderModelId !== null && builderModelId.includes(":") ? builderModelId.split(":")[0] : null;

  if (configuredReviewer !== null) {
    const configuredId = `${configuredReviewer.instanceId}:${configuredReviewer.model}`;
    if (builderModelId === null || configuredId !== builderModelId) {
      return configuredReviewer;
    }
  }

  if (builderInstance === "claude") {
    return { instanceId: "codex", model: "gpt-5" };
  }
  return { instanceId: "claude", model: "claude-opus-4-5" };
};

const matchesPathPattern = (filePath: string, pattern: string): boolean => {
  const normalizedFile = filePath.replace(/^\/+/, "");
  const normalizedPattern = pattern.replace(/^\/+/, "");
  if (normalizedPattern === "" || normalizedPattern === "*" || normalizedPattern === "**") {
    return true;
  }
  if (normalizedPattern.endsWith("/")) {
    return normalizedFile.startsWith(normalizedPattern);
  }
  if (normalizedPattern.includes("*")) {
    const regexStr = normalizedPattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "__DOUBLE_STAR__")
      .replace(/\*/g, "[^/]*")
      .replace(/__DOUBLE_STAR__/g, ".*");
    return new RegExp(`^${regexStr}$`).test(normalizedFile);
  }
  return normalizedFile === normalizedPattern || normalizedFile.startsWith(`${normalizedPattern}/`);
};

const allPathsInAutoMergeAllowlist = (
  changedPaths: ReadonlyArray<string>,
  allowlist: ReadonlyArray<string>,
): boolean => {
  if (changedPaths.length === 0 || allowlist.length === 0) return false;
  return changedPaths.every((filePath) =>
    allowlist.some((pattern) => matchesPathPattern(filePath, pattern)),
  );
};

const reviewBabysitWorkflow = workflow(
  WORKFLOW_NAME,
  {
    version: 1,
    payload: ReviewBabysitPayload,
    returns: ReviewBabysitResult,
    asks: {
      "merge-approval": "Approve PR merge or reject with 30-day cooldown",
      "ci-escalation": "PR checks or review failed after max babysit cycles",
    },
  },
  Effect.fn(function* (payload, run) {
    if (!isHttpUrl(payload.prUrl)) {
      return yield* stop(`Invalid PR URL: ${payload.prUrl}`);
    }
    const prKey = sanitizeKey(payload.prUrl);
    const label = payload.title ?? payload.branch ?? payload.prUrl;
    yield* title(`Review & Babysit: ${label}`);
    yield* tags(["hippo", "review", "babysit"]);
    yield* subject(payload.prUrl);

    const config = yield* step(
      "load-repo-config",
      { returns: LoadedReviewConfig },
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
          asString(rawConfig?.reviewerEnvironment) ??
          asString(rawConfig?.environment);
        const configuredReviewer = parseModelSpec(rawConfig?.reviewerModel);
        const builderModel = parseModelSpec(rawConfig?.builderModel);
        const builderModelId =
          payload.builderModelId ??
          (builderModel !== null ? `${builderModel.instanceId}:${builderModel.model}` : null);
        const reviewerModel = selectDistinctReviewerModel(configuredReviewer, builderModelId);
        const fixerModel = builderModel ?? parseModelSpec(rawConfig?.fixerModel);
        const rawTrust = payload.trustLevel ?? asString(rawConfig?.trustLevel);
        const trustLevel: typeof TrustLevelSchema.Type =
          rawTrust === "observe" ||
          rawTrust === "draft_verify" ||
          rawTrust === "ready_babysit" ||
          rawTrust === "auto_merge"
            ? rawTrust
            : "ready_babysit";
        const rawMerge = asString(rawConfig?.mergeMethod);
        const mergeMethod: typeof MergeMethodSchema.Type =
          rawMerge === "merge" ||
          rawMerge === "squash" ||
          rawMerge === "rebase" ||
          rawMerge === "fast-forward"
            ? rawMerge
            : "squash";
        const rawRetries =
          typeof rawConfig?.ciMaxRetries === "number" && Number.isInteger(rawConfig.ciMaxRetries)
            ? rawConfig.ciMaxRetries
            : DEFAULT_CI_MAX_RETRIES;
        const ciMaxRetries = Math.max(1, Math.min(4, rawRetries));

        return {
          project,
          environment,
          reviewerModel,
          fixerModel,
          builderModelId,
          trustLevel,
          autoMergePaths: asStringArray(rawConfig?.autoMergePaths),
          baseBranch: payload.baseBranch ?? asString(rawConfig?.baseBranch) ?? "main",
          mergeMethod,
          ciMaxRetries,
        };
      }),
    );

    const cooldown = yield* step(
      "check-rejection-cooldown",
      {
        returns: Schema.Struct({
          blocked: Schema.Boolean,
          expiresAtIso: Schema.NullOr(Schema.String),
          reason: Schema.NullOr(Schema.String),
        }),
      },
      Effect.gen(function* () {
        const found = yield* store.entry(`hippo:review:cooldown:${prKey}`, CooldownRecord).get;
        if (Option.isNone(found)) {
          return { blocked: false, expiresAtIso: null, reason: null };
        }
        const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        if (found.value.expiresAtMs > nowMs) {
          return {
            blocked: true,
            expiresAtIso: found.value.expiresAtIso,
            reason: found.value.reason,
          };
        }
        return { blocked: false, expiresAtIso: null, reason: null };
      }),
    );

    if (cooldown.blocked) {
      return yield* skip(
        `PR is in 30-day rejection cooldown until ${cooldown.expiresAtIso ?? "future"}: ${cooldown.reason ?? ""}`,
      );
    }

    const prAddress = { project: config.project, url: payload.prUrl };
    let distinctModelLabel =
      config.reviewerModel !== null
        ? `${config.reviewerModel.instanceId}:${config.reviewerModel.model}`
        : "project-default";

    const runAdversarialReview = Effect.fn(function* (
      cycle: number,
      branchName: string,
      checksStatus: string,
    ) {
      const reviewBrief = [
        "You are the Hippo Adversarial Reviewer running pstack interrogate discipline.",
        "Use independent judgment from the builder to catch regressions, missed edge cases, security issues, and unverified claims.",
        "CRITICAL RULE: Keep ONLY evidence-backed findings. Every finding MUST cite exact file path, symbolOrLine, and concrete reproduction or code/test proof. Drop speculative nitpicks.",
        "Do NOT edit files or push commits.",
        "",
        `PR URL: ${payload.prUrl}`,
        `Head branch: ${branchName}`,
        `Base branch: ${config.baseBranch}`,
        `Current CI checks status: ${checksStatus}`,
        ...(payload.verificationSummary !== undefined
          ? [
              `Live verification summary (${payload.verificationPassed === true ? "PASSED" : "FAILED"}): ${payload.verificationSummary}`,
            ]
          : []),
        ...((payload.validationContract ?? []).length > 0
          ? [
              "",
              "Validation Contract:",
              ...(payload.validationContract ?? []).map(
                (item) => `- [${item.id}] ${item.assertion} -> Expected: ${item.expectedOutcome}`,
              ),
            ]
          : []),
        "",
        "Tasks:",
        `1. Fetch and inspect the full diff between origin/${config.baseBranch} and origin/${branchName} (git fetch origin ${branchName} && git diff origin/${config.baseBranch}...origin/${branchName}).`,
        "2. Inspect changedFiles and list every changed path in changedPaths.",
        "3. Interrogate correctness, invariants, schema serialization, error paths, security, and test coverage.",
        "4. Return verdict: 'approve' if zero critical/major evidence-backed issues exist, or 'request_changes' if any critical/major evidence-backed issue exists.",
      ].join("\n");

      const primary = yield* agent.try(`adversarial-review-${cycle}`, {
        project: config.project,
        ...(config.environment !== null ? { environment: config.environment } : {}),
        ...(config.reviewerModel !== null ? { model: config.reviewerModel } : {}),
        workspace: {
          type: "worktree",
          baseRef: `origin/${config.baseBranch}`,
          startFromOrigin: true,
        },
        runtimeMode: "approval-required",
        interactionMode: "plan",
        timeout: "30 minutes",
        brief: reviewBrief,
        returns: AdversarialReviewOutput,
      });

      if (primary.outcome === "done") {
        return primary.value;
      }

      distinctModelLabel = `fallback-default (primary ${distinctModelLabel} unavailable: ${primary.reason})`;
      const fallback = yield* agent(`adversarial-review-fallback-${cycle}`, {
        project: config.project,
        ...(config.environment !== null ? { environment: config.environment } : {}),
        workspace: {
          type: "worktree",
          baseRef: `origin/${config.baseBranch}`,
          startFromOrigin: true,
        },
        runtimeMode: "approval-required",
        interactionMode: "plan",
        timeout: "30 minutes",
        brief: reviewBrief,
        returns: AdversarialReviewOutput,
      });
      return fallback.value;
    });

    let ciFixAttempts = 0;
    let latestChecksStatus = "pending";
    let latestMergeability = "unknown";
    let latestIsDraft = true;
    let latestBranch = payload.branch ?? "HEAD";
    let latestReview: typeof AdversarialReviewOutput.Type | null = null;

    for (let cycle = 1; cycle <= config.ciMaxRetries + 1; cycle++) {
      const standing = yield* pullRequests.wait(`ci-wait-${cycle}`, prAddress, {
        until: "checks",
        timeout: "2 hours",
      });

      if (Option.isNone(standing)) {
        return yield* stop(`CI wait timed out on cycle ${cycle} for ${payload.prUrl}`);
      }

      if (standing.value.state === "merged") {
        return {
          prUrl: payload.prUrl,
          trustLevel: config.trustLevel,
          verdict: "approve",
          checksStatus: standing.value.checks,
          ciFixAttempts,
          merged: true,
          finalAction: "already-merged",
          distinctReviewerModelUsed: distinctModelLabel,
          summary: "Pull request was already merged while babysitting.",
        };
      }

      if (standing.value.state === "closed") {
        yield* step(
          `record-closed-cooldown-${cycle}`,
          { returns: Schema.Void },
          Effect.gen(function* () {
            const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
            const expiresAtMs = nowMs + REJECTION_COOLDOWN_MS;
            yield* store.entry(`hippo:review:cooldown:${prKey}`, CooldownRecord).set({
              prUrl: payload.prUrl,
              prKey,
              rejectedAtMs: nowMs,
              expiresAtMs,
              expiresAtIso: formatEpochIso(expiresAtMs),
              rejectedBy: "pr-closed",
              reason: "Pull request closed without merge",
            });
          }),
        );
        return yield* stop(
          `Pull request ${payload.prUrl} closed without merging (30-day cooldown recorded).`,
        );
      }

      latestChecksStatus = standing.value.checks;
      latestMergeability = standing.value.mergeability;

      const prDetail = yield* step(
        `read-pr-detail-${cycle}`,
        {
          returns: Schema.Struct({
            headBranch: Schema.String,
            isDraft: Schema.Boolean,
            failingChecks: Schema.Array(Schema.String),
          }),
        },
        pullRequests.read(prAddress).pipe(
          Effect.map((d) => ({
            headBranch: d.headBranch,
            isDraft: d.isDraft,
            failingChecks: d.checks
              .filter(
                (c) =>
                  c.status === "failure" ||
                  c.status === "cancelled" ||
                  c.status === "action-required",
              )
              .map((c) => `${c.name} (${c.status}): ${c.description ?? ""}`),
          })),
        ),
      );

      latestBranch = prDetail.headBranch;
      latestIsDraft = prDetail.isDraft;

      latestReview = yield* runAdversarialReview(cycle, latestBranch, latestChecksStatus);

      const ciPassing = latestChecksStatus === "passing" || latestChecksStatus === "none";
      const mergeable = latestMergeability !== "conflicting";
      const reviewApproved = latestReview.verdict === "approve";

      if (ciPassing && mergeable && reviewApproved) {
        break;
      }

      if (config.trustLevel === "observe" || cycle > config.ciMaxRetries) {
        break;
      }

      ciFixAttempts = cycle;
      const fixResult = yield* agent.try(`ci-fix-${cycle}`, {
        project: config.project,
        ...(config.environment !== null ? { environment: config.environment } : {}),
        ...(config.fixerModel !== null ? { model: config.fixerModel } : {}),
        workspace: {
          type: "worktree",
          baseRef: `origin/${config.baseBranch}`,
          startFromOrigin: true,
        },
        runtimeMode: "full-access",
        timeout: "45 minutes",
        brief: [
          `Fix CI / conflict / evidence-backed review issues on PR branch '${latestBranch}' (${payload.prUrl}).`,
          `CI status: ${latestChecksStatus} | Mergeability: ${latestMergeability} | Review verdict: ${latestReview.verdict}`,
          ...(prDetail.failingChecks.length > 0
            ? ["Failing checks:", ...prDetail.failingChecks.map((c) => `- ${c}`)]
            : []),
          ...(latestReview.findings.length > 0
            ? [
                "Evidence-backed adversarial review findings:",
                ...latestReview.findings.map(
                  (f) =>
                    `- [${f.severity}] ${f.file} (${f.symbolOrLine}): ${f.issue} | Evidence: ${f.evidence}`,
                ),
              ]
            : []),
          "",
          "Instructions:",
          `1. Fetch and check out '${latestBranch}' (git fetch origin ${latestBranch} && git checkout ${latestBranch}).`,
          `2. If conflicting with ${config.baseBranch}, merge or rebase origin/${config.baseBranch} cleanly.`,
          "3. Fix only the failing checks and evidence-backed findings listed above, run local checks, commit, and push to origin.",
          "4. Never force-push main and never merge the PR.",
        ].join("\n"),
        returns: CiFixOutput,
      });

      if (fixResult.outcome === "failed" || !fixResult.value.pushed) {
        const escalation = yield* ask(`ci-fix-escalation-${cycle}`, {
          kind: "ci-escalation",
          title: `Babysit fix attempt ${cycle} stalled for ${label}`,
          choices: [
            {
              value: "retry-wait",
              description: "Wait for CI checks again (I pushed a fix manually)",
            },
            {
              value: "reject-30d",
              description: "Reject PR and start 30-day cooldown",
              requireReason: true,
            },
          ],
          data: {
            prUrl: payload.prUrl,
            branch: latestBranch,
            checksStatus: latestChecksStatus,
            mergeability: latestMergeability,
            fixOutcome: fixResult.outcome === "failed" ? fixResult.reason : fixResult.value.summary,
          },
          links: [{ label: "Pull Request", url: payload.prUrl }],
          timeout: "3 days",
        });

        if (Option.isNone(escalation) || escalation.value.choice === "reject-30d") {
          const reason = Option.isNone(escalation)
            ? "CI babysit escalation timed out"
            : (escalation.value.reason ?? "Rejected during CI babysit");
          yield* step(
            `record-escalation-cooldown-${cycle}`,
            { returns: Schema.Void },
            Effect.gen(function* () {
              const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
              const expiresAtMs = nowMs + REJECTION_COOLDOWN_MS;
              yield* store.entry(`hippo:review:cooldown:${prKey}`, CooldownRecord).set({
                prUrl: payload.prUrl,
                prKey,
                rejectedAtMs: nowMs,
                expiresAtMs,
                expiresAtIso: formatEpochIso(expiresAtMs),
                rejectedBy: Option.isSome(escalation)
                  ? (escalation.value.answeredBy ?? "human")
                  : "timeout",
                reason,
              });
            }),
          );
          return yield* stop(`PR rejected during CI babysit (30-day cooldown): ${reason}`);
        }
      }
    }

    const review = latestReview ?? {
      verdict: "request_changes" as const,
      summary: "No review completed.",
      findings: [],
      changedPaths: [],
    };

    const reviewComment = [
      `### Hippo Adversarial Review (${review.verdict === "approve" ? "APPROVED" : "CHANGES REQUESTED"})`,
      "",
      `Reviewer model: \`${distinctModelLabel}\` | Trust level: \`${config.trustLevel}\` | CI checks: \`${latestChecksStatus}\``,
      "",
      review.summary,
      ...(review.findings.length > 0
        ? [
            "",
            "Evidence-backed findings:",
            ...review.findings.map(
              (f) =>
                `- **[${f.severity}]** \`${f.file}\` (${f.symbolOrLine}): ${f.issue} -- Evidence: ${f.evidence}`,
            ),
          ]
        : ["", "No evidence-backed critical or major issues found."]),
      "",
      `Run: \`${run.id}\``,
    ].join("\n");

    yield* step.try(
      "post-review-comment",
      { returns: Schema.Void },
      pullRequests.comment(prAddress, reviewComment),
    );

    const recordCooldown = (by: string, reason: string) =>
      step(
        "record-human-rejection-cooldown",
        { returns: Schema.Void },
        Effect.gen(function* () {
          const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
          const expiresAtMs = nowMs + REJECTION_COOLDOWN_MS;
          yield* store.entry(`hippo:review:cooldown:${prKey}`, CooldownRecord).set({
            prUrl: payload.prUrl,
            prKey,
            rejectedAtMs: nowMs,
            expiresAtMs,
            expiresAtIso: formatEpochIso(expiresAtMs),
            rejectedBy: by,
            reason,
          });
        }),
      );

    if (config.trustLevel === "observe") {
      return {
        prUrl: payload.prUrl,
        trustLevel: config.trustLevel,
        verdict: review.verdict,
        checksStatus: latestChecksStatus,
        ciFixAttempts,
        merged: false,
        finalAction: "observed-comment-only",
        distinctReviewerModelUsed: distinctModelLabel,
        summary: review.summary,
      };
    }

    const allGreen =
      review.verdict === "approve" &&
      (latestChecksStatus === "passing" || latestChecksStatus === "none") &&
      latestMergeability !== "conflicting";

    if (config.trustLevel === "draft_verify") {
      const answer = yield* ask("draft-verify-gate", {
        kind: "merge-approval",
        title: `Draft verification & review complete (${allGreen ? "GREEN" : "NEEDS ATTENTION"}): ${label}`,
        choices: [
          {
            value: "mark-ready",
            description: "Mark PR ready for review (do not merge)",
          },
          {
            value: "merge-now",
            description: "Mark ready and merge PR now",
          },
          {
            value: "keep-draft",
            description: "Keep PR as draft",
          },
          {
            value: "reject-30d",
            description: "Close/reject PR and record 30-day cooldown",
            requireReason: true,
          },
        ],
        data: {
          prUrl: payload.prUrl,
          trustLevel: config.trustLevel,
          checksStatus: latestChecksStatus,
          mergeability: latestMergeability,
          verdict: review.verdict,
          findings: review.findings,
          changedPaths: review.changedPaths,
        },
        links: [{ label: "Pull Request", url: payload.prUrl }],
        timeout: "3 days",
      });

      if (Option.isNone(answer) || answer.value.choice === "keep-draft") {
        return {
          prUrl: payload.prUrl,
          trustLevel: config.trustLevel,
          verdict: review.verdict,
          checksStatus: latestChecksStatus,
          ciFixAttempts,
          merged: false,
          finalAction: "kept-draft",
          distinctReviewerModelUsed: distinctModelLabel,
          summary: review.summary,
        };
      }

      if (answer.value.choice === "reject-30d") {
        const why = answer.value.reason ?? "Rejected in draft_verify review";
        yield* recordCooldown(answer.value.answeredBy ?? "human", why);
        return yield* stop(`PR rejected (30-day cooldown): ${why}`);
      }

      if (latestIsDraft) {
        yield* step.try(
          "mark-ready-from-draft-verify",
          { returns: Schema.Void },
          pullRequests.act(prAddress, "ready"),
        );
      }

      if (answer.value.choice === "merge-now") {
        yield* step(
          "merge-from-draft-verify",
          { returns: Schema.Void },
          pullRequests.act(prAddress, "merge", { mergeMethod: config.mergeMethod }),
        );
        return {
          prUrl: payload.prUrl,
          trustLevel: config.trustLevel,
          verdict: review.verdict,
          checksStatus: latestChecksStatus,
          ciFixAttempts,
          merged: true,
          finalAction: "human-approved-merge",
          distinctReviewerModelUsed: distinctModelLabel,
          summary: review.summary,
        };
      }

      return {
        prUrl: payload.prUrl,
        trustLevel: config.trustLevel,
        verdict: review.verdict,
        checksStatus: latestChecksStatus,
        ciFixAttempts,
        merged: false,
        finalAction: "marked-ready",
        distinctReviewerModelUsed: distinctModelLabel,
        summary: review.summary,
      };
    }

    if (allGreen && latestIsDraft) {
      yield* step.try(
        "mark-pr-ready",
        { returns: Schema.Void },
        pullRequests.act(prAddress, "ready"),
      );
    }

    const canAutoMerge =
      config.trustLevel === "auto_merge" &&
      allGreen &&
      allPathsInAutoMergeAllowlist(review.changedPaths, config.autoMergePaths);

    if (canAutoMerge) {
      yield* step(
        "auto-merge-pr",
        { returns: Schema.Void },
        pullRequests.act(prAddress, "merge", { mergeMethod: config.mergeMethod }),
      );
      return {
        prUrl: payload.prUrl,
        trustLevel: config.trustLevel,
        verdict: review.verdict,
        checksStatus: latestChecksStatus,
        ciFixAttempts,
        merged: true,
        finalAction: "auto-merged-allowlisted-paths",
        distinctReviewerModelUsed: distinctModelLabel,
        summary: review.summary,
      };
    }

    const gateReason =
      config.trustLevel === "auto_merge" && allGreen
        ? "Changed paths fall outside autoMergePaths allowlist; human merge approval required."
        : allGreen
          ? "PR passed CI checks and adversarial review; awaiting human merge approval."
          : "CI checks, mergeability, or adversarial review requires human judgment before merging.";

    const mergeDecision = yield* ask("approve-merge", {
      kind: "merge-approval",
      title: `Merge gate (${allGreen ? "READY" : "NEEDS ATTENTION"}): ${label}`,
      choices: [
        ...(allGreen
          ? [
              {
                value: "merge",
                description: `Merge PR via ${config.mergeMethod}`,
              },
            ]
          : []),
        {
          value: "hold",
          description: "Keep PR open without merging",
        },
        {
          value: "reject-30d",
          description: "Reject PR and enforce 30-day cooldown",
          requireReason: true,
        },
      ],
      data: {
        prUrl: payload.prUrl,
        trustLevel: config.trustLevel,
        gateReason,
        checksStatus: latestChecksStatus,
        mergeability: latestMergeability,
        verdict: review.verdict,
        findings: review.findings,
        changedPaths: review.changedPaths,
        autoMergePaths: config.autoMergePaths,
      },
      links: [{ label: "Pull Request", url: payload.prUrl }],
      timeout: "3 days",
    });

    if (Option.isNone(mergeDecision) || mergeDecision.value.choice === "hold") {
      return {
        prUrl: payload.prUrl,
        trustLevel: config.trustLevel,
        verdict: review.verdict,
        checksStatus: latestChecksStatus,
        ciFixAttempts,
        merged: false,
        finalAction: Option.isNone(mergeDecision) ? "merge-gate-timed-out" : "held-open",
        distinctReviewerModelUsed: distinctModelLabel,
        summary: review.summary,
      };
    }

    if (mergeDecision.value.choice === "reject-30d") {
      const why = mergeDecision.value.reason ?? "Rejected at merge gate";
      yield* recordCooldown(mergeDecision.value.answeredBy ?? "human", why);
      return yield* stop(`PR rejected at merge gate (30-day cooldown): ${why}`);
    }

    yield* step(
      "merge-pr-approved",
      { returns: Schema.Void },
      pullRequests.act(prAddress, "merge", { mergeMethod: config.mergeMethod }),
    );

    return {
      prUrl: payload.prUrl,
      trustLevel: config.trustLevel,
      verdict: review.verdict,
      checksStatus: latestChecksStatus,
      ciFixAttempts,
      merged: true,
      finalAction: "human-approved-merge",
      distinctReviewerModelUsed: distinctModelLabel,
      summary: review.summary,
    };
  }),
);

export default [reviewBabysitWorkflow];
