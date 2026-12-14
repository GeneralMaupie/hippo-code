import {
  type BotSpec,
  type GuardDecision,
  PendingApproval,
  type PendingApprovalKind,
  type ResolveApprovalInput,
} from "@hippo/factory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerConfig } from "../../config.ts";

const ApprovalsArrayJson = Schema.fromJsonString(Schema.Array(PendingApproval));
const decodeApprovalsJson = Schema.decodeUnknownEffect(ApprovalsArrayJson);
const encodeApprovalsJson = Schema.encodeEffect(ApprovalsArrayJson);
const decodePendingApprovalUnknown = Schema.decodeUnknownEffect(PendingApproval);

export class ReviewerGuardError extends Schema.TaggedError<ReviewerGuardError>()(
  "ReviewerGuardError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isReviewerGuardError = Schema.is(ReviewerGuardError);

const SENSITIVE_ACTION_PREFIXES = [
  "workflow:merge",
  "workflow:deploy",
  "pr:merge",
  "git:push:force",
  "git:push --force",
  "shell:git push --force",
  "vm:takeover",
  "shell:rm",
  "secret:",
] as const;

const READ_ONLY_PREFIXES = [
  "workflow:list",
  "workflow:status",
  "workflow:read",
  "vm:status",
  "evidence:",
  "bot:read",
  "git:status",
  "git:diff",
] as const;

export interface CreateApprovalInput {
  readonly kind: PendingApprovalKind;
  readonly botId?: string;
  readonly runId?: string;
  readonly action: string;
  readonly target: string;
  readonly summary: string;
  readonly reason: string;
  readonly takeoverUrl?: string;
  readonly payload?: Schema.Json;
}

export interface RequestApprovalResult {
  readonly approval: PendingApproval;
  readonly awaitResolution: Effect.Effect<ResolveApprovalInput>;
}

export interface ReviewerGuardShape {
  readonly evaluate: (bot: BotSpec, actionKey: string) => GuardDecision;
  readonly createApproval: (
    input: CreateApprovalInput,
  ) => Effect.Effect<PendingApproval, ReviewerGuardError>;
  readonly requestApproval: (
    input: CreateApprovalInput,
  ) => Effect.Effect<RequestApprovalResult, ReviewerGuardError>;
  readonly listPending: () => Effect.Effect<ReadonlyArray<PendingApproval>, ReviewerGuardError>;
  readonly listAll: () => Effect.Effect<ReadonlyArray<PendingApproval>, ReviewerGuardError>;
  readonly getApproval: (
    id: string,
  ) => Effect.Effect<Option.Option<PendingApproval>, ReviewerGuardError>;
  readonly resolve: (
    id: string,
    input: ResolveApprovalInput,
  ) => Effect.Effect<PendingApproval, ReviewerGuardError>;
}

function escapeRegexChar(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

export function matchGlobPattern(pattern: string, candidate: string): boolean {
  const normalizedPattern = pattern.trim().toLowerCase();
  const normalizedCandidate = candidate.trim().toLowerCase();
  if (normalizedPattern === "*") {
    return true;
  }
  let regexSource = "^";
  for (const ch of normalizedPattern) {
    if (ch === "*") {
      regexSource += ".*";
    } else if (ch === "?") {
      regexSource += ".";
    } else {
      regexSource += escapeRegexChar(ch);
    }
  }
  regexSource += "$";
  return new RegExp(regexSource).test(normalizedCandidate);
}

export function evaluateGuardDecision(bot: BotSpec, actionKey: string): GuardDecision {
  const normalizedAction = actionKey.trim();
  const matched = bot.guardRules.filter((rule) => matchGlobPattern(rule.pattern, normalizedAction));

  const denyRule = matched.find((rule) => rule.action === "deny");
  if (denyRule !== undefined) {
    return {
      action: "deny",
      matchedRuleId: denyRule.id,
      reason: denyRule.reason,
    };
  }

  const askRule = matched.find((rule) => rule.action === "ask");
  if (askRule !== undefined) {
    return {
      action: "ask",
      matchedRuleId: askRule.id,
      reason: askRule.reason,
    };
  }

  const allowRule = matched.find((rule) => rule.action === "allow");
  if (allowRule !== undefined) {
    return {
      action: "allow",
      matchedRuleId: allowRule.id,
      reason: allowRule.reason,
    };
  }

  const lowerAction = normalizedAction.toLowerCase();
  const isSensitive = SENSITIVE_ACTION_PREFIXES.some((prefix) => lowerAction.startsWith(prefix));
  const isReadOnly = READ_ONLY_PREFIXES.some((prefix) => lowerAction.startsWith(prefix));

  if (bot.trustLevel === "observe" && !isReadOnly) {
    return {
      action: isSensitive ? "deny" : "ask",
      reason: `Bot '${bot.id}' has trustLevel 'observe'; mutating action '${normalizedAction}' requires operator intervention.`,
    };
  }

  if (isSensitive) {
    return {
      action: "ask",
      reason: `Sensitive action '${normalizedAction}' defaults to human approval.`,
    };
  }

  return {
    action: "allow",
    reason: "Allowed by default non-sensitive factory policy.",
  };
}

export class ReviewerGuardService extends Context.Service<
  ReviewerGuardService,
  ReviewerGuardShape
>()("t3/hippo/guard/ReviewerGuardService") {
  static readonly layer = Layer.effect(
    ReviewerGuardService,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;

      const stateDir = path.join(config.stateDir, "hippo");
      const approvalsPath = path.join(stateDir, "approvals.json");
      const waiters = new Map<string, Deferred.Deferred<ResolveApprovalInput>>();

      const wrapError =
        (operation: string, message: string) =>
        (cause: unknown): ReviewerGuardError =>
          isReviewerGuardError(cause)
            ? cause
            : new ReviewerGuardError({
                operation,
                message,
                cause,
              });

      const readAll = Effect.fn("ReviewerGuardService.readAll")(function* () {
        const exists = yield* fs.exists(approvalsPath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return [] as ReadonlyArray<PendingApproval>;
        }
        const raw = yield* fs
          .readFileString(approvalsPath)
          .pipe(Effect.mapError(wrapError("readAll", `Failed to read ${approvalsPath}.`)));
        return yield* decodeApprovalsJson(raw).pipe(
          Effect.mapError(wrapError("readAll", `Invalid approvals JSON in ${approvalsPath}.`)),
        );
      });

      const writeAll = Effect.fn("ReviewerGuardService.writeAll")(function* (
        approvals: ReadonlyArray<PendingApproval>,
      ) {
        yield* fs
          .makeDirectory(stateDir, { recursive: true })
          .pipe(Effect.mapError(wrapError("writeAll", `Failed to create ${stateDir}.`)));
        const encoded = yield* encodeApprovalsJson(approvals).pipe(
          Effect.mapError(wrapError("writeAll", "Failed to encode approvals JSON.")),
        );
        yield* fs
          .writeFileString(approvalsPath, `${encoded}\n`)
          .pipe(Effect.mapError(wrapError("writeAll", `Failed to write ${approvalsPath}.`)));
      });

      const createApproval = Effect.fn("ReviewerGuardService.createApproval")(function* (
        input: CreateApprovalInput,
      ) {
        const id = `apr-${yield* random.uuidV4()}`;
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        const candidate = {
          id,
          kind: input.kind,
          ...(input.botId !== undefined ? { botId: input.botId } : {}),
          ...(input.runId !== undefined ? { runId: input.runId } : {}),
          action: input.action,
          target: input.target,
          summary: input.summary,
          reason: input.reason,
          status: "pending" as const,
          ...(input.takeoverUrl !== undefined ? { takeoverUrl: input.takeoverUrl } : {}),
          createdAt,
          ...(input.payload !== undefined ? { payload: input.payload } : {}),
        };
        const validated = yield* decodePendingApprovalUnknown(candidate).pipe(
          Effect.mapError(wrapError("createApproval", "Invalid PendingApproval payload.")),
        );
        const existing = yield* readAll();
        yield* writeAll([validated, ...existing]);
        return validated;
      });

      const requestApproval = Effect.fn("ReviewerGuardService.requestApproval")(function* (
        input: CreateApprovalInput,
      ) {
        const approval = yield* createApproval(input);
        const deferred = yield* Deferred.make<ResolveApprovalInput>();
        waiters.set(approval.id, deferred);
        return {
          approval,
          awaitResolution: Deferred.await(deferred),
        } satisfies RequestApprovalResult;
      });

      const listAll = Effect.fn("ReviewerGuardService.listAll")(function* () {
        const items = yield* readAll();
        return items.toSorted((left, right) => {
          if (left.status === "pending" && right.status !== "pending") return -1;
          if (left.status !== "pending" && right.status === "pending") return 1;
          return right.createdAt.localeCompare(left.createdAt);
        });
      });

      const listPending = Effect.fn("ReviewerGuardService.listPending")(function* () {
        const all = yield* listAll();
        return all.filter((item) => item.status === "pending");
      });

      const getApproval = Effect.fn("ReviewerGuardService.getApproval")(function* (id: string) {
        const all = yield* readAll();
        const found = all.find((item) => item.id === id);
        return found !== undefined ? Option.some(found) : Option.none<PendingApproval>();
      });

      const resolve = Effect.fn("ReviewerGuardService.resolve")(function* (
        id: string,
        input: ResolveApprovalInput,
      ) {
        const all = yield* readAll();
        const index = all.findIndex((item) => item.id === id);
        if (index === -1) {
          return yield* new ReviewerGuardError({
            operation: "resolve",
            message: `Unknown approval request: ${id}`,
          });
        }

        const current = all[index]!;
        if (current.status !== "pending") {
          return yield* new ReviewerGuardError({
            operation: "resolve",
            message: `Approval '${id}' is already resolved (${current.status}).`,
          });
        }

        const resolvedAt = DateTime.formatIso(yield* DateTime.now);
        const updated: PendingApproval = {
          ...current,
          status: input.decision,
          resolvedAt,
          ...(input.note !== undefined ? { resolutionNote: input.note } : {}),
        };

        const next = [...all];
        next[index] = updated;
        yield* writeAll(next);

        const waiter = waiters.get(id);
        if (waiter !== undefined) {
          waiters.delete(id);
          yield* Deferred.succeed(waiter, input).pipe(Effect.ignore);
        }

        return updated;
      });

      return ReviewerGuardService.of({
        evaluate: evaluateGuardDecision,
        createApproval,
        requestApproval,
        listPending,
        listAll,
        getApproval,
        resolve,
      });
    }),
  );
}
