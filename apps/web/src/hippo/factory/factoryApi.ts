import type {
  BlueprintToggleInput,
  BotEgressPolicy,
  BotRunTriggerInput,
  BotSpec,
  BotVmMode,
  BotVmRecord,
  BotVmStatus,
  FactoryBlueprintSummary,
  FactoryRunSummary,
  FactoryStage,
  GuardAction,
  HippoBotWithVm,
  HippoHealthStatus,
  HostConnectInfo,
  PendingApproval,
  PendingApprovalKind,
  PendingApprovalStatus,
  ResolveApprovalInput,
  TrustLevel,
  VerificationArtifact,
} from "@hippo/factory/contracts";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react";

import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import {
  PrimaryEnvironmentDisabledError,
  resolvePrimaryEnvironmentHttpUrl,
} from "../../environments/primary/target";
import { m } from "../../i18n/messages";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection } from "../../state/session";

export class FactoryApiError extends Schema.TaggedError<FactoryApiError>()("FactoryApiError", {
  status: Schema.Number,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const isFactoryApiError = Schema.is(FactoryApiError);
const isPrimaryEnvironmentDisabledError = Schema.is(PrimaryEnvironmentDisabledError);

export const FACTORY_STAGES: ReadonlyArray<FactoryStage> = [
  "intake",
  "spec",
  "build",
  "verify",
  "review",
  "ship",
];

export const FACTORY_STAGE_LABELS: Record<FactoryStage, string | Msg> = {
  intake: msg("Intake"),
  spec: msg("Spec"),
  build: msg("Build"),
  verify: msg("Verify"),
  review: msg("Review"),
  ship: msg("Ship"),
};

export const TRUST_LEVEL_OPTIONS: ReadonlyArray<{
  readonly value: TrustLevel;
  readonly label: string | Msg;
  readonly description: string | Msg;
}> = [
  {
    value: "observe",
    label: msg("Observe"),
    description: msg("Investigates and reports findings without writing code."),
  },
  {
    value: "draft_verify",
    label: msg("Draft & Verify"),
    description: msg("Produces verified draft PRs and attaches test evidence."),
  },
  {
    value: "ready_babysit",
    label: msg("Ready & Babysit"),
    description: msg("Opens ready PRs and monitors CI checks with guard gates."),
  },
  {
    value: "auto_merge",
    label: msg("Auto-merge"),
    description: msg("May merge verified changes unless a guard rule asks first."),
  },
];

export const VM_MODE_OPTIONS: ReadonlyArray<{
  readonly value: BotVmMode;
  readonly label: string | Msg;
}> = [
  { value: "dedicated", label: msg("Dedicated VM") },
  { value: "ephemeral", label: msg("Ephemeral VM") },
  { value: "shared", label: msg("Shared VM") },
  { value: "host", label: msg("Host") },
];

export const VM_EGRESS_OPTIONS: ReadonlyArray<{
  readonly value: BotEgressPolicy;
  readonly label: string | Msg;
}> = [
  { value: "open", label: msg("Open egress") },
  { value: "allowlist", label: msg("Allowlist only") },
  { value: "none", label: msg("No egress") },
];

export const GUARD_ACTION_OPTIONS: ReadonlyArray<{
  readonly value: GuardAction;
  readonly label: string | Msg;
}> = [
  { value: "allow", label: msg("Allow") },
  { value: "ask", label: msg("Ask human") },
  { value: "deny", label: msg("Deny") },
];

export const APPROVAL_KIND_LABELS: Record<PendingApprovalKind, string | Msg> = {
  guard: msg("Guard gate"),
  "workflow-proposal": msg("Workflow proposal"),
  "vm-takeover": msg("VM takeover"),
  "workflow-ask": msg("Workflow question"),
};

export const APPROVAL_STATUS_LABELS: Record<PendingApprovalStatus, string | Msg> = {
  pending: msg("Pending"),
  approved: msg("Approved"),
  denied: msg("Denied"),
  expired: msg("Expired"),
};

export const VM_STATUS_LABELS: Record<BotVmStatus, string | Msg> = {
  creating: msg("Creating"),
  running: msg("Running"),
  stopped: msg("Stopped"),
  destroying: msg("Stopping"),
  error: msg("Error"),
};

export function trustLevelBadgeVariant(
  trustLevel: TrustLevel,
): "secondary" | "info" | "warning" | "success" {
  switch (trustLevel) {
    case "observe":
      return "secondary";
    case "draft_verify":
      return "info";
    case "ready_babysit":
      return "warning";
    case "auto_merge":
      return "success";
  }
}

export function vmStatusBadgeVariant(
  status: BotVmStatus,
): "success" | "secondary" | "warning" | "error" {
  switch (status) {
    case "running":
      return "success";
    case "creating":
    case "destroying":
      return "warning";
    case "error":
      return "error";
    case "stopped":
      return "secondary";
  }
}

export function approvalKindBadgeVariant(
  kind: PendingApprovalKind,
): "warning" | "info" | "error" | "secondary" {
  switch (kind) {
    case "guard":
      return "warning";
    case "workflow-proposal":
      return "info";
    case "vm-takeover":
      return "error";
    case "workflow-ask":
      return "secondary";
  }
}

export function approvalStatusBadgeVariant(
  status: PendingApprovalStatus,
): "warning" | "success" | "error" | "secondary" {
  switch (status) {
    case "pending":
      return "warning";
    case "approved":
      return "success";
    case "denied":
      return "error";
    case "expired":
      return "secondary";
  }
}

export function isSafeExternalHttpUrl(rawUrl: string | undefined | null): rawUrl is string {
  if (!rawUrl || !rawUrl.trim()) return false;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (typeof window === "undefined") {
    return /^https?:\/\//i.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function resolveVmBrowserUrl(vm: BotVmRecord | null | undefined): string | null {
  if (!vm) return null;
  if (isSafeExternalHttpUrl(vm.browserStreamUrl)) return vm.browserStreamUrl;
  if (isSafeExternalHttpUrl(vm.endpointUrl)) return vm.endpointUrl;
  if (vm.environmentId) {
    const prepared = readPreparedConnection(vm.environmentId as EnvironmentId);
    if (prepared && isSafeExternalHttpUrl(prepared.httpBaseUrl)) {
      return prepared.httpBaseUrl;
    }
  }
  return null;
}

export function resolvePublicHref(rawUrl: string, publicUrl?: string): string {
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  const base =
    publicUrl?.trim() ||
    (typeof window !== "undefined" ? window.location.origin : "http://localhost");
  try {
    return new URL(rawUrl, base).toString();
  } catch {
    return rawUrl;
  }
}

export function createDefaultBotSpec(): BotSpec {
  return {
    id: "",
    name: "",
    role: "",
    description: "",
    enabled: true,
    systemPrompt: "",
    skills: ["poteto-mode"],
    modelRouting: {
      default: "claude:claude-sonnet-4-5",
    },
    vm: {
      mode: "dedicated",
      cpus: 2,
      memoryMb: 2048,
      idleStopMinutes: 15,
      persistBrowserProfile: true,
      egressPolicy: "open",
    },
    trustLevel: "draft_verify",
    permissions: {
      canStartWorkflows: [],
      canProposeWorkflows: true,
      canInvokeBots: [],
      canManageOwnVm: true,
      maxConcurrentRuns: 2,
      maxRetriesPerTask: 3,
    },
    guardRules: [],
    triggers: [{ type: "manual" }],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorMessage(payload: unknown, status: number, statusText: string): string {
  if (isRecord(payload)) {
    if (typeof payload.error === "string" && payload.error.trim()) return payload.error;
    if (typeof payload.message === "string" && payload.message.trim()) return payload.message;
  }
  if (typeof payload === "string" && payload.trim()) return payload;
  if (statusText.trim()) return `${status} ${statusText}`;
  return m(msg`Request failed with status ${{ status }}`);
}

async function resolveFactoryTarget(pathWithQuery: string): Promise<{
  readonly url: string;
  readonly headers: Headers;
  readonly credentials: RequestCredentials;
}> {
  const primaryId = readPrimaryEnvironmentId();
  const prepared = primaryId ? readPreparedConnection(primaryId) : null;
  const headers = new Headers();

  let url: string;
  try {
    const parsed = new URL(pathWithQuery, "http://hippo.local");
    const params: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      params[key] = value;
    });
    url = resolvePrimaryEnvironmentHttpUrl(
      parsed.pathname,
      Object.keys(params).length > 0 ? params : undefined,
    );
  } catch (error) {
    if (isPrimaryEnvironmentDisabledError(error) && prepared !== null) {
      url = new URL(pathWithQuery, prepared.httpBaseUrl).toString();
    } else if (isPrimaryEnvironmentDisabledError(error)) {
      url = pathWithQuery;
    } else {
      throw error;
    }
  }

  if (prepared?.httpAuthorization?._tag === "Bearer") {
    headers.set("authorization", `Bearer ${prepared.httpAuthorization.token}`);
    return { url, headers, credentials: "omit" };
  }

  const desktopToken = await readDesktopPrimaryBearerToken();
  if (desktopToken) {
    headers.set("authorization", `Bearer ${desktopToken}`);
    return { url, headers, credentials: "omit" };
  }

  return { url, headers, credentials: "include" };
}

async function requestFactoryJson<T>(
  pathWithQuery: string,
  options?: {
    readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly body?: unknown;
    readonly signal?: AbortSignal;
  },
): Promise<T> {
  const { url, headers, credentials } = await resolveFactoryTarget(pathWithQuery);
  const method = options?.method ?? "GET";
  if (options?.body !== undefined) {
    headers.set("content-type", "application/json");
  }

  const response = await fetch(url, {
    method,
    headers,
    credentials,
    cache: "no-store",
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    throw new FactoryApiError({
      detail: readErrorMessage(parsed, response.status, response.statusText),
      status: response.status,
    });
  }

  return parsed as T;
}

function unwrapArray<T>(payload: unknown, keys: ReadonlyArray<string>): ReadonlyArray<T> {
  if (Array.isArray(payload)) return payload as ReadonlyArray<T>;
  if (isRecord(payload)) {
    for (const key of keys) {
      const candidate = payload[key];
      if (Array.isArray(candidate)) return candidate as ReadonlyArray<T>;
    }
  }
  return [];
}

function unwrapBotWithVm(payload: unknown): HippoBotWithVm {
  if (isRecord(payload) && isRecord(payload.bot)) {
    return payload as unknown as HippoBotWithVm;
  }
  return {
    bot: payload as BotSpec,
    vm: null,
  };
}

export async function fetchFactoryHealth(signal?: AbortSignal): Promise<HippoHealthStatus> {
  return requestFactoryJson<HippoHealthStatus>(
    "/api/hippo/health",
    signal ? { signal } : undefined,
  );
}

export async function fetchFactoryBots(
  signal?: AbortSignal,
): Promise<ReadonlyArray<HippoBotWithVm>> {
  const payload = await requestFactoryJson<unknown>(
    "/api/hippo/bots",
    signal ? { signal } : undefined,
  );
  return unwrapArray<HippoBotWithVm>(payload, ["bots", "items"]);
}

export async function createFactoryBot(bot: BotSpec): Promise<HippoBotWithVm> {
  const payload = await requestFactoryJson<unknown>("/api/hippo/bots", {
    method: "POST",
    body: bot,
  });
  return unwrapBotWithVm(payload);
}

export async function updateFactoryBot(bot: BotSpec): Promise<HippoBotWithVm> {
  const payload = await requestFactoryJson<unknown>(
    `/api/hippo/bots/${encodeURIComponent(bot.id)}`,
    {
      method: "PUT",
      body: bot,
    },
  );
  return unwrapBotWithVm(payload);
}

export async function deleteFactoryBot(botId: string): Promise<void> {
  await requestFactoryJson<void>(`/api/hippo/bots/${encodeURIComponent(botId)}`, {
    method: "DELETE",
  });
}

export async function startFactoryBotVm(botId: string): Promise<BotVmRecord> {
  const payload = await requestFactoryJson<unknown>(
    `/api/hippo/bots/${encodeURIComponent(botId)}/vm/start`,
    { method: "POST", body: {} },
  );
  if (isRecord(payload) && isRecord(payload.vm)) {
    return payload.vm as unknown as BotVmRecord;
  }
  return payload as BotVmRecord;
}

export async function stopFactoryBotVm(botId: string): Promise<BotVmRecord> {
  const payload = await requestFactoryJson<unknown>(
    `/api/hippo/bots/${encodeURIComponent(botId)}/vm/stop`,
    { method: "POST", body: {} },
  );
  if (isRecord(payload) && isRecord(payload.vm)) {
    return payload.vm as unknown as BotVmRecord;
  }
  return payload as BotVmRecord;
}

export async function runFactoryBot(
  botId: string,
  input: BotRunTriggerInput = {},
): Promise<{ readonly runId?: string }> {
  return requestFactoryJson<{ readonly runId?: string }>(
    `/api/hippo/bots/${encodeURIComponent(botId)}/run`,
    { method: "POST", body: input },
  );
}

export async function fetchFactoryRuns(
  signal?: AbortSignal,
): Promise<ReadonlyArray<FactoryRunSummary>> {
  const payload = await requestFactoryJson<unknown>(
    "/api/hippo/runs",
    signal ? { signal } : undefined,
  );
  return unwrapArray<FactoryRunSummary>(payload, ["runs", "items"]);
}

export async function fetchRunEvidence(
  runId: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<VerificationArtifact>> {
  const payload = await requestFactoryJson<unknown>(
    `/api/hippo/runs/${encodeURIComponent(runId)}/evidence`,
    signal ? { signal } : undefined,
  );
  return unwrapArray<VerificationArtifact>(payload, ["artifacts", "evidence", "items"]);
}

export async function fetchFactoryApprovals(
  signal?: AbortSignal,
): Promise<ReadonlyArray<PendingApproval>> {
  const payload = await requestFactoryJson<unknown>(
    "/api/hippo/approvals",
    signal ? { signal } : undefined,
  );
  return unwrapArray<PendingApproval>(payload, ["approvals", "items"]);
}

export async function resolveFactoryApproval(
  approvalId: string,
  input: ResolveApprovalInput,
): Promise<PendingApproval> {
  const payload = await requestFactoryJson<unknown>(
    `/api/hippo/approvals/${encodeURIComponent(approvalId)}/resolve`,
    { method: "POST", body: input },
  );
  if (isRecord(payload) && isRecord(payload.approval)) {
    return payload.approval as unknown as PendingApproval;
  }
  return payload as PendingApproval;
}

export async function fetchFactoryBlueprints(
  signal?: AbortSignal,
): Promise<ReadonlyArray<FactoryBlueprintSummary>> {
  const payload = await requestFactoryJson<unknown>(
    "/api/hippo/blueprints",
    signal ? { signal } : undefined,
  );
  return unwrapArray<FactoryBlueprintSummary>(payload, ["blueprints", "items"]);
}

export async function toggleFactoryBlueprint(
  name: string,
  input: BlueprintToggleInput,
): Promise<FactoryBlueprintSummary> {
  const path = `/api/hippo/blueprints/${encodeURIComponent(name)}/toggle`;
  try {
    const payload = await requestFactoryJson<unknown>(path, {
      method: "POST",
      body: input,
    });
    if (isRecord(payload) && isRecord(payload.blueprint)) {
      return payload.blueprint as unknown as FactoryBlueprintSummary;
    }
    return payload as FactoryBlueprintSummary;
  } catch (error) {
    if (isFactoryApiError(error) && (error.status === 404 || error.status === 405)) {
      const payload = await requestFactoryJson<unknown>(
        `/api/hippo/blueprints/${encodeURIComponent(name)}`,
        { method: "PATCH", body: input },
      );
      if (isRecord(payload) && isRecord(payload.blueprint)) {
        return payload.blueprint as unknown as FactoryBlueprintSummary;
      }
      return payload as FactoryBlueprintSummary;
    }
    throw error;
  }
}

export async function fetchHostConnectInfo(options?: {
  readonly mintNew?: boolean;
  readonly signal?: AbortSignal;
}): Promise<HostConnectInfo> {
  const primaryMethod = options?.mintNew ? "POST" : "GET";
  const fallbackMethod = options?.mintNew ? "GET" : "POST";
  try {
    return await requestFactoryJson<HostConnectInfo>("/api/hippo/host/connect", {
      method: primaryMethod,
      ...(primaryMethod === "POST" ? { body: {} } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (isFactoryApiError(error) && (error.status === 404 || error.status === 405)) {
      return requestFactoryJson<HostConnectInfo>("/api/hippo/host/connect", {
        method: fallbackMethod,
        ...(fallbackMethod === "POST" ? { body: {} } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    }
    throw error;
  }
}
