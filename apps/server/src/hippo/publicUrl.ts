// oxlint-disable-next-line effecttsgo/node-builtin-import -- HMAC-SHA256 verification and timingSafeEqual without requiring extra crypto layers in route callers.
import * as NodeCrypto from "node:crypto";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const DEFAULT_TIMESTAMP_TOLERANCE_SECONDS = 300;
const DEFAULT_REPLAY_CACHE_TTL_MS = 10 * 60 * 1000;
const UNSAFE_PUBLIC_URL_CHARS = /[\u0000-\u0020\u007f'"\\]/;
const UNSAFE_PATH_CHARS = /[\u0000-\u0020\u007f\\?#]/;
const WHSEC_PREFIX = "whsec_";

export class InvalidPublicUrlError extends Schema.TaggedError<InvalidPublicUrlError>()(
  "InvalidPublicUrlError",
  {
    reason: Schema.String,
    message: Schema.String,
  },
) {}

export class WebhookVerificationError extends Schema.TaggedError<WebhookVerificationError>()(
  "WebhookVerificationError",
  {
    code: Schema.Literals([
      "missing_secret",
      "invalid_secret",
      "missing_header",
      "invalid_timestamp",
      "timestamp_out_of_range",
      "replay_detected",
      "invalid_signature",
      "invalid_token",
    ]),
    message: Schema.String,
  },
) {}

export type WebhookHeadersLike =
  | Headers
  | Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;

export interface StandardWebhooksReplayCache {
  readonly checkAndRecord: (webhookId: string, nowMs: number) => boolean;
  readonly clear: () => void;
}

export function makeStandardWebhooksReplayCache(
  ttlMs: number = DEFAULT_REPLAY_CACHE_TTL_MS,
): StandardWebhooksReplayCache {
  const seen = new Map<string, number>();

  const prune = (nowMs: number) => {
    for (const [id, expiresAt] of seen) {
      if (expiresAt <= nowMs) {
        seen.delete(id);
      }
    }
  };

  return {
    checkAndRecord(webhookId: string, nowMs: number): boolean {
      prune(nowMs);
      const existingExpiry = seen.get(webhookId);
      if (existingExpiry !== undefined && existingExpiry > nowMs) {
        return false;
      }
      seen.set(webhookId, nowMs + ttlMs);
      return true;
    },
    clear() {
      seen.clear();
    },
  };
}

const defaultReplayCache = makeStandardWebhooksReplayCache();

export function normalizePublicBaseUrlSync(
  raw: string,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: string; readonly message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: "empty",
      message: "Public URL must not be empty.",
    };
  }
  if (UNSAFE_PUBLIC_URL_CHARS.test(trimmed)) {
    return {
      ok: false,
      reason: "unsafe_characters",
      message: "Public URL contains unsupported whitespace, quotes, or control characters.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: "invalid_url",
      message: "Public URL must be an absolute http:// or https:// URL.",
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: "unsupported_protocol",
      message: "Public URL must use http:// or https://.",
    };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      reason: "credentials_not_allowed",
      message: "Public URL must not include embedded credentials.",
    };
  }
  if (parsed.search.length > 0) {
    return {
      ok: false,
      reason: "query_not_allowed",
      message: "Public URL must not include a query string.",
    };
  }
  if (parsed.hash.length > 0) {
    return {
      ok: false,
      reason: "fragment_not_allowed",
      message: "Public URL must not include a URL fragment.",
    };
  }
  if (parsed.hostname.length === 0) {
    return {
      ok: false,
      reason: "missing_host",
      message: "Public URL must include a host.",
    };
  }

  const cleanedPath = parsed.pathname.replace(/\/+$/, "");
  return {
    ok: true,
    value: `${parsed.protocol}//${parsed.host}${cleanedPath}`,
  };
}

export const validatePublicBaseUrl = Effect.fn("hippo.validatePublicBaseUrl")(function* (
  raw: string,
) {
  const normalized = normalizePublicBaseUrlSync(raw);
  if (!normalized.ok) {
    return yield* new InvalidPublicUrlError({
      reason: normalized.reason,
      message: normalized.message,
    });
  }
  return normalized.value;
});

const readConfiguredEnvVar = Effect.fn("hippo.readConfiguredEnvVar")(function* (name: string) {
  const fromConfig = yield* Config.String(name).pipe(
    Config.option,
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isSome(fromConfig)) {
    const trimmed = fromConfig.value.trim();
    return trimmed.length > 0 ? Option.some(trimmed) : Option.none<string>();
  }

  const env = yield* HostProcess.Environment;
  const fromEnv = env[name]?.trim() ?? "";
  return fromEnv.length > 0 ? Option.some(fromEnv) : Option.none<string>();
});

export const readPublicUrl = Effect.fn("hippo.readPublicUrl")(function* () {
  const raw = yield* readConfiguredEnvVar("PUBLIC_URL");
  if (Option.isNone(raw)) {
    return Option.none<string>();
  }
  return Option.some(yield* validatePublicBaseUrl(raw.value));
});

export const readPublicWebhookBaseUrl = Effect.fn("hippo.readPublicWebhookBaseUrl")(function* () {
  const override = yield* readConfiguredEnvVar("HIPPO_PUBLIC_WEBHOOK_BASE_URL");
  if (Option.isSome(override)) {
    return Option.some(yield* validatePublicBaseUrl(override.value));
  }
  return yield* readPublicUrl();
});

export const resolvePublicWebhookUrl = Effect.fn("hippo.resolvePublicWebhookUrl")(function* (
  baseUrl: string,
  webhookPath: string,
) {
  const normalizedBase = yield* validatePublicBaseUrl(baseUrl);
  const trimmedPath = webhookPath.trim();
  if (
    trimmedPath.length === 0 ||
    trimmedPath.startsWith("//") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedPath) ||
    UNSAFE_PATH_CHARS.test(trimmedPath)
  ) {
    return yield* new InvalidPublicUrlError({
      reason: "invalid_webhook_path",
      message: "Webhook path must be a relative URL path without query or fragment.",
    });
  }
  const normalizedPath = trimmedPath.startsWith("/") ? trimmedPath : `/${trimmedPath}`;
  return `${normalizedBase}${normalizedPath}`;
});

export const resolvePublicPairingUrl = Effect.fn("hippo.resolvePublicPairingUrl")(function* (
  baseUrl: string,
  token: string,
) {
  const normalizedBase = yield* validatePublicBaseUrl(baseUrl);
  const trimmedToken = token.trim();
  if (trimmedToken.length === 0) {
    return yield* new InvalidPublicUrlError({
      reason: "empty_pairing_token",
      message: "Pairing token must not be empty.",
    });
  }
  return setPairingTokenOnUrl(new URL(normalizedBase), trimmedToken).toString();
});

function readHeader(headers: WebhookHeadersLike, name: string): string | null {
  const target = name.toLowerCase();
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const value = headers.get(target)?.trim() ?? "";
    return value.length > 0 ? value : null;
  }
  for (const [key, rawValue] of Object.entries(headers)) {
    if (key.toLowerCase() !== target || rawValue === undefined) {
      continue;
    }
    const candidate = Array.isArray(rawValue) ? rawValue[0] : rawValue;
    const trimmed = typeof candidate === "string" ? candidate.trim() : "";
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
}

function constantTimeDigestEquals(left: string, right: string): boolean {
  const leftDigest = NodeCrypto.createHash("sha256").update(left, "utf8").digest();
  const rightDigest = NodeCrypto.createHash("sha256").update(right, "utf8").digest();
  return NodeCrypto.timingSafeEqual(leftDigest, rightDigest);
}

function decodeStandardWebhookSecret(secret: string): Buffer | null {
  const trimmed = secret.trim();
  if (!trimmed.startsWith(WHSEC_PREFIX)) {
    return null;
  }
  const encoded = trimmed.slice(WHSEC_PREFIX.length);
  if (encoded.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    return null;
  }
  const bytes = Buffer.from(encoded, "base64");
  return bytes.length > 0 ? bytes : null;
}

export interface VerifyStandardWebhooksInput {
  readonly headers: WebhookHeadersLike;
  readonly rawBody: string | Uint8Array;
  readonly secret: string;
  readonly toleranceSeconds?: number;
  readonly replayCache?: StandardWebhooksReplayCache;
}

export const verifyStandardWebhooks = Effect.fn("hippo.verifyStandardWebhooks")(function* (
  input: VerifyStandardWebhooksInput,
) {
  if (input.secret.trim().length === 0) {
    return yield* new WebhookVerificationError({
      code: "missing_secret",
      message: "Standard Webhooks signing secret is not configured.",
    });
  }
  const secretBytes = decodeStandardWebhookSecret(input.secret);
  if (secretBytes === null) {
    return yield* new WebhookVerificationError({
      code: "invalid_secret",
      message: "Standard Webhooks signing secret must use whsec_<base64> format.",
    });
  }

  const webhookId = readHeader(input.headers, "webhook-id");
  if (webhookId === null) {
    return yield* new WebhookVerificationError({
      code: "missing_header",
      message: "Missing webhook-id header.",
    });
  }
  const webhookTimestamp = readHeader(input.headers, "webhook-timestamp");
  if (webhookTimestamp === null) {
    return yield* new WebhookVerificationError({
      code: "missing_header",
      message: "Missing webhook-timestamp header.",
    });
  }
  const webhookSignature = readHeader(input.headers, "webhook-signature");
  if (webhookSignature === null) {
    return yield* new WebhookVerificationError({
      code: "missing_header",
      message: "Missing webhook-signature header.",
    });
  }

  if (!/^\d+$/.test(webhookTimestamp)) {
    return yield* new WebhookVerificationError({
      code: "invalid_timestamp",
      message: "Invalid webhook-timestamp header.",
    });
  }
  const timestampSeconds = Number(webhookTimestamp);
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0) {
    return yield* new WebhookVerificationError({
      code: "invalid_timestamp",
      message: "Invalid webhook-timestamp header.",
    });
  }

  const nowMs = yield* Clock.currentTimeMillis;
  const nowSeconds = Math.floor(nowMs / 1000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TIMESTAMP_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    return yield* new WebhookVerificationError({
      code: "timestamp_out_of_range",
      message: "Webhook timestamp is outside the accepted tolerance window.",
    });
  }

  const bodyText =
    typeof input.rawBody === "string"
      ? input.rawBody
      : new TextDecoder("utf-8").decode(input.rawBody);
  const signedContent = `${webhookId}.${webhookTimestamp}.${bodyText}`;
  const expectedSignature = NodeCrypto.createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");

  const candidates = webhookSignature.split(/\s+/).filter((entry) => entry.length > 0);
  const matched = candidates.some((entry) => {
    const commaIndex = entry.indexOf(",");
    if (commaIndex <= 0) {
      return false;
    }
    const version = entry.slice(0, commaIndex);
    const sig = entry.slice(commaIndex + 1);
    if (version !== "v1" || sig.length === 0) {
      return false;
    }
    return constantTimeDigestEquals(sig, expectedSignature);
  });

  if (!matched) {
    return yield* new WebhookVerificationError({
      code: "invalid_signature",
      message: "Webhook signature verification failed.",
    });
  }

  const replayCache = input.replayCache ?? defaultReplayCache;
  if (!replayCache.checkAndRecord(webhookId, nowMs)) {
    return yield* new WebhookVerificationError({
      code: "replay_detected",
      message: "Duplicate webhook-id rejected.",
    });
  }

  return {
    webhookId,
    timestampSeconds,
  } as const;
});

export interface VerifyStaticTokenHeaderInput {
  readonly headers: WebhookHeadersLike;
  readonly expectedToken: string;
  readonly headerName?: string;
  readonly prefix?: string;
}

export const verifyStaticTokenHeader = Effect.fn("hippo.verifyStaticTokenHeader")(function* (
  input: VerifyStaticTokenHeaderInput,
) {
  const expected = input.expectedToken.trim();
  if (expected.length === 0) {
    return yield* new WebhookVerificationError({
      code: "missing_secret",
      message: "Webhook token is not configured.",
    });
  }

  const headerName = input.headerName?.trim() || "x-webhook-token";
  const rawHeader = readHeader(input.headers, headerName);
  if (rawHeader === null) {
    return yield* new WebhookVerificationError({
      code: "missing_header",
      message: `Missing ${headerName} header.`,
    });
  }

  let candidate = rawHeader;
  const prefix = input.prefix;
  if (prefix !== undefined && prefix.length > 0) {
    if (candidate.length < prefix.length) {
      return yield* new WebhookVerificationError({
        code: "invalid_token",
        message: "Webhook token prefix mismatch.",
      });
    }
    const actualPrefix = candidate.slice(0, prefix.length);
    if (actualPrefix.toLowerCase() !== prefix.toLowerCase()) {
      return yield* new WebhookVerificationError({
        code: "invalid_token",
        message: "Webhook token prefix mismatch.",
      });
    }
    candidate = candidate.slice(prefix.length).trim();
  }

  if (candidate.length === 0 || !constantTimeDigestEquals(candidate, expected)) {
    return yield* new WebhookVerificationError({
      code: "invalid_token",
      message: "Webhook token verification failed.",
    });
  }

  return { headerName } as const;
});
