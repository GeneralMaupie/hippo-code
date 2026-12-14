import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { BotSpec } from "@hippo/factory";
import { AuthStandardClientScopes } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
} from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { ServerConfig } from "../../config.ts";
import { BotRegistryService } from "../bots/BotRegistryService.ts";
import { ReviewerGuardService } from "../guard/ReviewerGuardService.ts";
import { BotVmDriver } from "../vm/BotVmDriver.ts";
import { BotVmManager } from "../vm/BotVmManager.ts";
import { HippoHttp } from "./hippoRoutes.ts";

const HealthSchema = Schema.Struct({
  ok: Schema.Boolean,
  app: Schema.String,
  publicUrl: Schema.optional(Schema.String),
});
const BotsListSchema = Schema.Struct({
  bots: Schema.Array(Schema.Struct({ bot: BotSpec, vm: Schema.NullOr(Schema.Unknown) })),
});
const HostConnectResponseSchema = Schema.Struct({
  publicUrl: Schema.String,
  pairingToken: Schema.String,
  pairingUrl: Schema.String,
  clientCommandSh: Schema.String,
  clientCommandPs1: Schema.String,
  workerCommandSh: Schema.String,
});
const BlueprintToggleResponseSchema = Schema.Struct({
  blueprint: Schema.Struct({
    name: Schema.String,
    enabled: Schema.Boolean,
  }),
});
const ResolveApprovalResponseSchema = Schema.Struct({
  approval: Schema.Struct({
    id: Schema.String,
    status: Schema.String,
  }),
});

const decodeHealthJson = Schema.decodeUnknownEffect(Schema.fromJsonString(HealthSchema));
const decodeBotsListJson = Schema.decodeUnknownEffect(Schema.fromJsonString(BotsListSchema));
const decodeHostConnectJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HostConnectResponseSchema),
);
const decodeBlueprintToggleJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BlueprintToggleResponseSchema),
);
const decodeResolveApprovalJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ResolveApprovalResponseSchema),
);

function makeTestDriverLayer() {
  return Layer.succeed(
    BotVmDriver,
    BotVmDriver.of({
      kind: "docker",
      isAvailable: () => Effect.succeed(false),
      startVm: () => Effect.die("unused"),
      stopVm: () => Effect.void,
      removeVm: () => Effect.void,
      inspectVm: () => Effect.succeedNone,
      listManagedVms: () => Effect.succeed([]),
    }),
  );
}

describe("HippoHttp & Installer Routes", () => {
  it.live(
    "serves health, templated host installers, authenticated bot/approval/blueprint endpoints, and host pairing info",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "hippo-http-routes-" });
        const baseDir = path.join(rootDir, "base");
        const cwdDir = path.join(rootDir, "cwd");
        const installDir = path.join(cwdDir, "install");
        const blueprintsDir = path.join(cwdDir, "hippo", "blueprints");
        yield* fs.makeDirectory(installDir, { recursive: true });
        yield* fs.makeDirectory(blueprintsDir, { recursive: true });

        yield* fs.writeFileString(
          path.join(installDir, "host.sh"),
          '#!/usr/bin/env bash\nSERVER_URL="${HIPPO_SERVER_URL:-${PUBLIC_URL:-}}"\necho "$SERVER_URL"\n',
        );
        yield* fs.writeFileString(
          path.join(installDir, "host.ps1"),
          "param(\n  [string] $Server = $env:HIPPO_SERVER_URL,\n  [switch] $Yes\n)\n",
        );
        yield* fs.writeFileString(
          path.join(blueprintsDir, "04-live-verify.ts"),
          "export const blueprint = true;\n",
        );

        const configLayer = ServerConfig.layerTest(cwdDir, baseDir).pipe(
          Layer.provide(NodeServices.layer),
        );
        const coreDeps = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
        const envLayer = Layer.succeed(HostProcess.Environment, {
          PUBLIC_URL: "https://hippo.example.com",
        });

        const authLayer = EnvironmentAuth.layerRuntime.pipe(
          Layer.provide(configLayer),
          Layer.provide(coreDeps),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
        );
        const registryLayer = BotRegistryService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(coreDeps),
          Layer.provide(envLayer),
        );
        const guardLayer = ReviewerGuardService.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(coreDeps),
        );
        const vmLayer = BotVmManager.layer.pipe(
          Layer.provide(makeTestDriverLayer()),
          Layer.provide(configLayer),
          Layer.provide(NodeServices.layer),
        );

        const serviceLayer = Layer.mergeAll(
          NodeHttpServer.layerTest,
          FetchHttpClient.layer,
          registryLayer,
          guardLayer,
          vmLayer,
          authLayer,
          configLayer,
          envLayer,
          coreDeps,
        );

        yield* Effect.gen(function* () {
          yield* Layer.build(
            HttpRouter.serve(HippoHttp.layer, {
              disableLogger: true,
              disableListenLog: true,
            }),
          );
          const server = yield* HttpServer.HttpServer;
          const address = server.address as NetAddress.InetAddress;
          const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
          const baseHttpUrl = `http://${host}:${address.port}`;
          const client = yield* HttpClient.HttpClient;

          // 1. Unauthenticated /api/health and /api/hippo/health succeed.
          const healthRes = yield* client.execute(
            HttpClientRequest.get(`${baseHttpUrl}/api/hippo/health`),
          );
          expect(healthRes.status).toBe(200);
          const health = yield* decodeHealthJson(yield* healthRes.text);
          expect(health.ok).toBe(true);
          expect(health.app).toBe("Hippo Code");
          expect(health.publicUrl).toBe("https://hippo.example.com");

          // 2. Templated host installers inject PUBLIC_URL safely.
          const hostShRes = yield* client.execute(
            HttpClientRequest.get(`${baseHttpUrl}/install/host.sh`),
          );
          expect(hostShRes.status).toBe(200);
          expect(yield* hostShRes.text).toContain("'https://hippo.example.com'");

          const hostPsRes = yield* client.execute(
            HttpClientRequest.get(`${baseHttpUrl}/install/host.ps1`),
          );
          expect(hostPsRes.status).toBe(200);
          expect(yield* hostPsRes.text).toContain("'https://hippo.example.com'");

          // Invalid ?server= override returns 400.
          const badServerRes = yield* client.execute(
            HttpClientRequest.get(
              `${baseHttpUrl}/install/host.sh?server=${encodeURIComponent("https://bad'$(id)")}`,
            ),
          );
          expect(badServerRes.status).toBe(400);

          // 3. Protected endpoint refuses unauthenticated callers.
          const unauthBotsRes = yield* client.execute(
            HttpClientRequest.get(`${baseHttpUrl}/api/hippo/bots`),
          );
          expect(unauthBotsRes.status).toBe(401);

          // Mint pairing link and exchange for bearer access token via EnvironmentAuth.
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const pairing = yield* serverAuth.createPairingLink({
            scopes: AuthStandardClientScopes,
            subject: "one-time-token",
            label: "test-suite",
          });
          const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            pairing.credential,
            AuthStandardClientScopes,
            { label: "test-suite", deviceType: "desktop" },
          );
          const authHeader = `Bearer ${exchanged.access_token}`;

          // 4. Authenticated /api/hippo/bots returns seeded starter bots.
          const botsRes = yield* client.execute(
            HttpClientRequest.get(`${baseHttpUrl}/api/hippo/bots`).pipe(
              HttpClientRequest.setHeader("Authorization", authHeader),
            ),
          );
          expect(botsRes.status).toBe(200);
          const botsBody = yield* decodeBotsListJson(yield* botsRes.text);
          expect(botsBody.bots.length).toBeGreaterThanOrEqual(6);

          // 5. Blueprint toggle copies 04-live-verify.ts and returns updated blueprint.
          const toggleRes = yield* client.execute(
            HttpClientRequest.post(
              `${baseHttpUrl}/api/hippo/blueprints/hippo-live-verify/toggle`,
            ).pipe(
              HttpClientRequest.setHeader("Authorization", authHeader),
              HttpClientRequest.bodyText('{"enabled":true}', "application/json"),
            ),
          );
          expect(toggleRes.status).toBe(200);
          const toggled = yield* decodeBlueprintToggleJson(yield* toggleRes.text);
          expect(toggled.blueprint.enabled).toBe(true);

          // 6. Reviewer Guard approval creation & HTTP resolution.
          const guard = yield* ReviewerGuardService;
          const createdApproval = yield* guard.createApproval({
            kind: "guard",
            botId: "inner-loop-builder",
            action: "pr:merge:99",
            target: "PR #99",
            summary: "Merge verified PR #99",
            reason: "Human check required",
          });
          const resolveRes = yield* client.execute(
            HttpClientRequest.post(
              `${baseHttpUrl}/api/hippo/approvals/${createdApproval.id}/resolve`,
            ).pipe(
              HttpClientRequest.setHeader("Authorization", authHeader),
              HttpClientRequest.bodyText(
                '{"decision":"approved","note":"Ship it"}',
                "application/json",
              ),
            ),
          );
          expect(resolveRes.status).toBe(200);
          const resolvedBody = yield* decodeResolveApprovalJson(yield* resolveRes.text);
          expect(resolvedBody.approval.status).toBe("approved");

          // 7. Host connect endpoint returns pairing URL and OS installer commands.
          const connectRes = yield* client.execute(
            HttpClientRequest.post(`${baseHttpUrl}/api/hippo/host/connect`).pipe(
              HttpClientRequest.setHeader("Authorization", authHeader),
              HttpClientRequest.bodyText("{}", "application/json"),
            ),
          );
          expect(connectRes.status).toBe(200);
          const connectBody = yield* decodeHostConnectJson(yield* connectRes.text);
          expect(connectBody.publicUrl).toBe("https://hippo.example.com");
          expect(connectBody.pairingUrl).toContain("https://hippo.example.com/#token=");
          expect(connectBody.clientCommandSh).toContain("/install/host.sh");
          expect(connectBody.clientCommandPs1).toContain("/install/host.ps1");
          expect(connectBody.workerCommandSh).toContain("--worker");
        }).pipe(Effect.provide(serviceLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
