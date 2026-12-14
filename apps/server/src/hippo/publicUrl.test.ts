// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test fixture computes HMAC-SHA256 signatures for Standard Webhooks verification.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import {
  makeStandardWebhooksReplayCache,
  readPublicUrl,
  readPublicWebhookBaseUrl,
  resolvePublicPairingUrl,
  resolvePublicWebhookUrl,
  validatePublicBaseUrl,
  verifyStandardWebhooks,
  verifyStaticTokenHeader,
} from "./publicUrl.ts";

function signStandardWebhook(input: {
  readonly secret: string;
  readonly webhookId: string;
  readonly timestampSeconds: number;
  readonly body: string;
}): string {
  const key = Buffer.from(input.secret.slice("whsec_".length), "base64");
  const digest = NodeCrypto.createHmac("sha256", key)
    .update(`${input.webhookId}.${input.timestampSeconds}.${input.body}`)
    .digest("base64");
  return `v1,${digest}`;
}

describe("publicUrl", () => {
  it.effect("normalizes valid http and https URLs and strips trailing slashes", () =>
    Effect.gen(function* () {
      expect(yield* validatePublicBaseUrl("https://hippo.example.com/")).toBe(
        "https://hippo.example.com",
      );
      expect(yield* validatePublicBaseUrl("https://hippo.example.com:8443/sub///")).toBe(
        "https://hippo.example.com:8443/sub",
      );
      expect(yield* validatePublicBaseUrl("http://127.0.0.1:3773/")).toBe("http://127.0.0.1:3773");
    }),
  );

  it.effect(
    "rejects credentials, query strings, fragments, and unsafe protocols or characters",
    () =>
      Effect.gen(function* () {
        const invalidCases = [
          "",
          "   ",
          "ftp://hippo.example.com",
          "javascript:alert(1)",
          "https://user:pass@hippo.example.com",
          "https://hippo.example.com?foo=bar",
          "https://hippo.example.com#section",
          "https://hippo.example.com'injection",
          "not-a-url",
        ];

        for (const candidate of invalidCases) {
          const result = yield* validatePublicBaseUrl(candidate).pipe(Effect.flip);
          expect(result._tag).toBe("InvalidPublicUrlError");
        }
      }),
  );

  it.effect(
    "reads PUBLIC_URL and HIPPO_PUBLIC_WEBHOOK_BASE_URL from ConfigProvider and HostProcess.Environment",
    () =>
      Effect.gen(function* () {
        const noneResult = yield* readPublicUrl().pipe(
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
        );
        expect(Option.isNone(noneResult)).toBe(true);

        const fromConfig = yield* readPublicUrl().pipe(
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  PUBLIC_URL: "https://hippo.internal/",
                },
              }),
            ),
          ),
        );
        expect(fromConfig).toEqual(Option.some("https://hippo.internal"));

        const webhookOverride = yield* readPublicWebhookBaseUrl().pipe(
          Effect.provideService(HostProcess.Environment, {
            PUBLIC_URL: "https://hippo.internal",
            HIPPO_PUBLIC_WEBHOOK_BASE_URL: "https://hooks.hippo.internal/",
          }),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
        );
        expect(webhookOverride).toEqual(Option.some("https://hooks.hippo.internal"));
      }),
  );

  it.effect("resolves public webhook URLs and pairing URLs safely", () =>
    Effect.gen(function* () {
      const webhookUrl = yield* resolvePublicWebhookUrl(
        "https://hippo.example.com/root/",
        "api/hooks/wf-123/tok",
      );
      expect(webhookUrl).toBe("https://hippo.example.com/root/api/hooks/wf-123/tok");

      const badWebhookPath = yield* resolvePublicWebhookUrl(
        "https://hippo.example.com",
        "//evil.example.com/hook",
      ).pipe(Effect.flip);
      expect(badWebhookPath._tag).toBe("InvalidPublicUrlError");

      const pairingUrl = yield* resolvePublicPairingUrl(
        "https://hippo.example.com/",
        "pair-secret-123",
      );
      expect(pairingUrl).toBe("https://hippo.example.com/#token=pair-secret-123");
    }),
  );

  it.effect("verifies Standard Webhooks signatures, tolerance window, and replay protection", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("1700000000 seconds");
      const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const secret = `whsec_${Buffer.from("super-secret-signing-key-32-bytes").toString("base64")}`;
      const body = JSON.stringify({ event: "pull_request.opened", number: 42 });
      const webhookId = "msg_01JHIPPOTEST";
      const sig = signStandardWebhook({
        secret,
        webhookId,
        timestampSeconds: nowSeconds,
        body,
      });
      const replayCache = makeStandardWebhooksReplayCache(60_000);

      const verified = yield* verifyStandardWebhooks({
        headers: {
          "Webhook-Id": webhookId,
          "Webhook-Timestamp": String(nowSeconds),
          "Webhook-Signature": `v1,invalidSignature ${sig}`,
        },
        rawBody: body,
        secret,
        replayCache,
      });
      expect(verified).toEqual({ webhookId, timestampSeconds: nowSeconds });

      const replay = yield* verifyStandardWebhooks({
        headers: {
          "webhook-id": webhookId,
          "webhook-timestamp": String(nowSeconds),
          "webhook-signature": sig,
        },
        rawBody: body,
        secret,
        replayCache,
      }).pipe(Effect.flip);
      expect(replay.code).toBe("replay_detected");

      yield* TestClock.adjust("61 seconds");
      const expiredWindow = yield* verifyStandardWebhooks({
        headers: {
          "webhook-id": "msg_01JHIPPOTEST_2",
          "webhook-timestamp": String(nowSeconds - 400),
          "webhook-signature": signStandardWebhook({
            secret,
            webhookId: "msg_01JHIPPOTEST_2",
            timestampSeconds: nowSeconds - 400,
            body,
          }),
        },
        rawBody: body,
        secret,
        replayCache,
      }).pipe(Effect.flip);
      expect(expiredWindow.code).toBe("timestamp_out_of_range");

      const wrongSig = yield* verifyStandardWebhooks({
        headers: {
          "webhook-id": "msg_01JHIPPOTEST_3",
          "webhook-timestamp": String(nowSeconds + 61),
          "webhook-signature": "v1,dGhpcy1pcy1ub3QtdmFsaWQ=",
        },
        rawBody: body,
        secret,
        replayCache,
      }).pipe(Effect.flip);
      expect(wrongSig.code).toBe("invalid_signature");
    }),
  );

  it.effect("verifies static token headers case-insensitively with optional prefix stripping", () =>
    Effect.gen(function* () {
      const ok = yield* verifyStaticTokenHeader({
        headers: {
          Authorization: "bearer top-secret-token",
        },
        expectedToken: "top-secret-token",
        headerName: "authorization",
        prefix: "Bearer ",
      });
      expect(ok).toEqual({ headerName: "authorization" });

      const badPrefix = yield* verifyStaticTokenHeader({
        headers: {
          Authorization: "Token top-secret-token",
        },
        expectedToken: "top-secret-token",
        headerName: "authorization",
        prefix: "Bearer ",
      }).pipe(Effect.flip);
      expect(badPrefix.code).toBe("invalid_token");

      const wrongToken = yield* verifyStaticTokenHeader({
        headers: {
          "X-Webhook-Token": "wrong-token",
        },
        expectedToken: "top-secret-token",
      }).pipe(Effect.flip);
      expect(wrongToken.code).toBe("invalid_token");
    }),
  );
});
