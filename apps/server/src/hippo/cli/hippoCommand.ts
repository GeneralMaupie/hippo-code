import { DEFAULT_TAILSCALE_SERVE_PORT } from "@t3tools/tailscale";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import { AuthStandardClientScopes } from "@t3tools/contracts";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { baseDirFlag, DurationFromString } from "../../cli/config.ts";
import * as ServerConfig from "../../config.ts";
import { resolveBaseDir } from "../../os-jank.ts";
import { BotRegistryService } from "../bots/BotRegistryService.ts";
import { ReviewerGuardService } from "../guard/ReviewerGuardService.ts";
import { readPublicUrl, resolvePublicPairingUrl, validatePublicBaseUrl } from "../publicUrl.ts";
import { BotVmManager } from "../vm/BotVmManager.ts";
import { DockerBotVmDriver } from "../vm/DockerBotVmDriver.ts";

const PairingOutputSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
  expiresAt: Schema.String,
  baseUrl: Schema.String,
});
const BotsJsonSchema = Schema.Array(Schema.Unknown);
const BlueprintsJsonSchema = Schema.Array(Schema.Unknown);
const ApprovalsJsonSchema = Schema.Array(Schema.Unknown);
const DoctorJsonSchema = Schema.Struct({
  publicUrl: Schema.NullOr(Schema.String),
  dockerProxyHealthy: Schema.Boolean,
  botCount: Schema.Int,
  blueprintCount: Schema.Int,
  pendingApprovals: Schema.Int,
});

const encodePairingJson = Schema.encodeEffect(Schema.fromJsonString(PairingOutputSchema));
const encodeBotsJson = Schema.encodeEffect(Schema.fromJsonString(BotsJsonSchema));
const encodeBlueprintsJson = Schema.encodeEffect(Schema.fromJsonString(BlueprintsJsonSchema));
const encodeApprovalsJson = Schema.encodeEffect(Schema.fromJsonString(ApprovalsJsonSchema));
const encodeDoctorJson = Schema.encodeEffect(Schema.fromJsonString(DoctorJsonSchema));

const makeCliServerConfig = Effect.fn("HippoCli.makeServerConfig")(function* (
  explicitBaseDir: Option.Option<string>,
) {
  const cwd = yield* HostProcess.WorkingDirectory;
  const envHome = yield* Config.String("T3CODE_HOME").pipe(Config.option);
  const resolvedBase = Option.isSome(explicitBaseDir)
    ? yield* resolveBaseDir(explicitBaseDir.value)
    : yield* resolveBaseDir(Option.getOrUndefined(envHome));
  const derivedPaths = yield* ServerConfig.deriveServerPaths(resolvedBase, undefined, {});

  return ServerConfig.make({
    logLevel: "Warn",
    traceMinLevel: "Info",
    traceTimingEnabled: false,
    traceBatchWindowMs: 1_000,
    traceMaxBytes: 10 * 1024 * 1024,
    traceMaxFiles: 10,
    otlpTracesUrl: undefined,
    otlpMetricsUrl: undefined,
    otlpLogsUrl: undefined,
    otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
    otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
    otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
    otelEnvironment: OtelEnvironment.none,
    mode: "web",
    port: 3773,
    host: "127.0.0.1",
    cwd,
    baseDir: resolvedBase,
    ...derivedPaths,
    staticDir: undefined,
    devUrl: undefined,
    devAllowedOrigins: [],
    noBrowser: true,
    startupPresentation: "headless",
    desktopBootstrapToken: undefined,
    desktopTelemetryFd: undefined,
    desktopBrowserFd: undefined,
    desktopBrowserControlFd: undefined,
    desktopTelemetryControlFd: undefined,
    resourceMonitorPath: undefined,
    autoBootstrapProjectFromCwd: false,
    logWebSocketEvents: false,
    tailscaleServeEnabled: false,
    tailscaleServePort: DEFAULT_TAILSCALE_SERVE_PORT,
  });
});

const baseUrlFlag = Flag.String("base-url").pipe(
  Flag.withDescription("Public Hippo Code base URL (defaults to PUBLIC_URL)."),
  Flag.optional,
);
const ttlFlag = Flag.String("ttl").pipe(
  Flag.withSchema(DurationFromString),
  Flag.withDescription("Token TTL, for example 5m or 1h."),
  Flag.optional,
);
const labelFlag = Flag.String("label").pipe(
  Flag.withDescription("Optional pairing connection label."),
  Flag.optional,
);
const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit machine-readable JSON output."),
  Flag.withDefault(false),
);
const noteFlag = Flag.String("note").pipe(
  Flag.withDescription("Optional resolution note."),
  Flag.optional,
);

const resolveCliPublicBaseUrl = Effect.fn("HippoCli.resolvePublicBaseUrl")(function* (
  override: Option.Option<string>,
) {
  if (Option.isSome(override)) {
    return yield* validatePublicBaseUrl(override.value).pipe(
      Effect.mapError((err) => new CliError.UserError({ cause: err.message })),
    );
  }
  const configured = yield* readPublicUrl().pipe(Effect.orElseSucceed(() => Option.none<string>()));
  if (Option.isSome(configured)) {
    return configured.value;
  }
  const port = Option.getOrElse(yield* Config.Int("T3CODE_PORT").pipe(Config.option), () => 3773);
  return `http://127.0.0.1:${port}`;
});

export const pairingLinkCommand = Command.make("pairing-link", {
  baseDir: baseDirFlag,
  baseUrl: baseUrlFlag,
  ttl: ttlFlag,
  label: labelFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Mint a single-use pairing token and formatted link using PUBLIC_URL or --base-url.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      const baseUrl = yield* resolveCliPublicBaseUrl(flags.baseUrl);
      const issued = yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        return yield* auth.createPairingLink({
          scopes: AuthStandardClientScopes,
          subject: "one-time-token",
          label: Option.getOrElse(flags.label, () => "hippo pairing-link"),
          ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
        });
      }).pipe(
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provide(ServerConfig.layer(serverConfig)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
          ),
        ),
      );

      const url = yield* resolvePublicPairingUrl(baseUrl, issued.credential).pipe(
        Effect.orElseSucceed(() => `${baseUrl}/#token=${encodeURIComponent(issued.credential)}`),
      );
      const expiresAt = DateTime.formatIso(issued.expiresAt);

      if (flags.json) {
        yield* Console.log(
          yield* encodePairingJson({
            url,
            token: issued.credential,
            expiresAt,
            baseUrl,
          }),
        );
        return;
      }

      yield* Console.log(`Pairing URL: ${url}`);
      yield* Console.log(`Token: ${issued.credential}`);
      yield* Console.log(`Expires: ${expiresAt}`);
    }),
  ),
);

const makeHippoCliLayer = (serverConfig: ServerConfig.ServerConfig["Service"]) =>
  Layer.mergeAll(
    BotRegistryService.layer,
    ReviewerGuardService.layer,
    BotVmManager.layer.pipe(Layer.provide(DockerBotVmDriver.layer)),
  ).pipe(Layer.provide(ServerConfig.layer(serverConfig)));

const botListSubcommand = Command.make("list", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List registered Hippo factory bots."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const bots = yield* registry.listBots();
        if (flags.json) {
          yield* Console.log(yield* encodeBotsJson(bots));
          return;
        }
        for (const bot of bots) {
          yield* Console.log(
            `${bot.id}\t${bot.enabled ? "enabled" : "disabled"}\tvm=${bot.vm.mode}\ttrust=${bot.trustLevel}\t${bot.name}`,
          );
        }
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

const botIdArg = Argument.String("bot-id").pipe(Argument.withDescription("Hippo bot identifier."));

const botShowSubcommand = Command.make("show", {
  botId: botIdArg,
  baseDir: baseDirFlag,
}).pipe(
  Command.withDescription("Inspect one Hippo bot YAML specification."),
  Command.withHandler((args) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(args.baseDir);
      yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const botOpt = yield* registry.getBot(args.botId);
        if (Option.isNone(botOpt)) {
          return yield* new CliError.UserError({ cause: `Bot '${args.botId}' not found.` });
        }
        const botsJson = yield* encodeBotsJson([botOpt.value]);
        yield* Console.log(botsJson);
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

const botSetEnabledSubcommand = (enabled: boolean) =>
  Command.make(enabled ? "enable" : "disable", {
    botId: botIdArg,
    baseDir: baseDirFlag,
  }).pipe(
    Command.withDescription(enabled ? "Enable a Hippo bot." : "Disable a Hippo bot."),
    Command.withHandler((args) =>
      Effect.gen(function* () {
        const serverConfig = yield* makeCliServerConfig(args.baseDir);
        yield* Effect.gen(function* () {
          const registry = yield* BotRegistryService;
          const botOpt = yield* registry.getBot(args.botId);
          if (Option.isNone(botOpt)) {
            return yield* new CliError.UserError({ cause: `Bot '${args.botId}' not found.` });
          }
          const updated = yield* registry.upsertBot({ ...botOpt.value, enabled });
          yield* Console.log(
            `Bot '${updated.id}' is now ${updated.enabled ? "enabled" : "disabled"}.`,
          );
        }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
      }),
    ),
  );

const botVmSubcommand = Command.make("vm", {
  botId: botIdArg,
  baseDir: baseDirFlag,
}).pipe(
  Command.withDescription("Show tracked VM state for a Hippo bot."),
  Command.withHandler((args) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(args.baseDir);
      yield* Effect.gen(function* () {
        const vmManager = yield* BotVmManager;
        const vm = yield* vmManager.getVm(args.botId);
        const healthy = yield* vmManager.checkDriverHealth();
        yield* Console.log(`driverHealthy=${healthy}`);
        if (Option.isNone(vm)) {
          yield* Console.log(`No VM state recorded for '${args.botId}'.`);
        } else {
          yield* Console.log(
            `${vm.value.vmId} status=${vm.value.status} mode=${vm.value.mode} container=${vm.value.containerId ?? "none"}`,
          );
        }
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

export const botCommand = Command.make("bot").pipe(
  Command.withDescription("Manage Hippo factory bots and bot VMs."),
  Command.withSubcommands([
    botListSubcommand,
    botShowSubcommand,
    botSetEnabledSubcommand(true),
    botSetEnabledSubcommand(false),
    botVmSubcommand,
  ]),
);

const approvalIdArg = Argument.String("approval-id").pipe(
  Argument.withDescription("Pending approval identifier."),
);

const factoryBlueprintsSubcommand = Command.make("blueprints", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List Hippo factory workflow blueprints."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const blueprints = yield* registry.listBlueprints();
        if (flags.json) {
          yield* Console.log(yield* encodeBlueprintsJson(blueprints));
          return;
        }
        for (const bp of blueprints) {
          yield* Console.log(
            `${bp.name}\tenabled=${bp.enabled}\ttrust=${bp.trustLevel}\tstage=${bp.stage}\t${bp.title}`,
          );
        }
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

const factoryApprovalsSubcommand = Command.make("approvals", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List pending Reviewer Guard approvals."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      yield* Effect.gen(function* () {
        const guard = yield* ReviewerGuardService;
        const pending = yield* guard.listPending();
        if (flags.json) {
          yield* Console.log(yield* encodeApprovalsJson(pending));
          return;
        }
        if (pending.length === 0) {
          yield* Console.log("No pending approvals.");
          return;
        }
        for (const item of pending) {
          yield* Console.log(`${item.id}\t${item.kind}\t${item.action}\t${item.summary}`);
        }
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

const factoryResolveSubcommand = (decision: "approved" | "denied") =>
  Command.make(decision === "approved" ? "approve" : "deny", {
    approvalId: approvalIdArg,
    note: noteFlag,
    baseDir: baseDirFlag,
  }).pipe(
    Command.withDescription(
      `${decision === "approved" ? "Approve" : "Deny"} a Reviewer Guard request.`,
    ),
    Command.withHandler((args) =>
      Effect.gen(function* () {
        const serverConfig = yield* makeCliServerConfig(args.baseDir);
        yield* Effect.gen(function* () {
          const guard = yield* ReviewerGuardService;
          const resolved = yield* guard.resolve(args.approvalId, {
            decision,
            ...(Option.isSome(args.note) ? { note: args.note.value } : {}),
          });
          yield* Console.log(`Approval '${resolved.id}' marked ${resolved.status}.`);
        }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
      }),
    ),
  );

const factoryStatusSubcommand = Command.make("status", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show Hippo Software Factory summary status."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const guard = yield* ReviewerGuardService;
        const vmManager = yield* BotVmManager;
        const bots = yield* registry.listBots();
        const blueprints = yield* registry.listBlueprints();
        const pending = yield* guard.listPending();
        const dockerProxyHealthy = yield* vmManager.checkDriverHealth();
        const publicUrl = Option.getOrNull(
          yield* readPublicUrl().pipe(Effect.orElseSucceed(() => Option.none<string>())),
        );
        if (flags.json) {
          yield* Console.log(
            yield* encodeDoctorJson({
              publicUrl,
              dockerProxyHealthy,
              botCount: bots.length,
              blueprintCount: blueprints.length,
              pendingApprovals: pending.length,
            }),
          );
          return;
        }
        yield* Console.log(`Public URL: ${publicUrl ?? "(not set)"}`);
        yield* Console.log(`Docker Proxy Healthy: ${dockerProxyHealthy}`);
        yield* Console.log(`Bots: ${bots.length}`);
        yield* Console.log(`Blueprints: ${blueprints.length}`);
        yield* Console.log(`Pending Approvals: ${pending.length}`);
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

export const factoryCommand = Command.make("factory").pipe(
  Command.withDescription(
    "Inspect and operate Hippo Software Factory runs, blueprints, and guards.",
  ),
  Command.withSubcommands([
    factoryStatusSubcommand,
    factoryBlueprintsSubcommand,
    factoryApprovalsSubcommand,
    factoryResolveSubcommand("approved"),
    factoryResolveSubcommand("denied"),
  ]),
);

const doctorSubcommand = Command.make("doctor", {
  baseDir: baseDirFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Check Hippo Code Docker VM proxy, PUBLIC_URL, bots, and approvals."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const serverConfig = yield* makeCliServerConfig(flags.baseDir);
      yield* Effect.gen(function* () {
        const registry = yield* BotRegistryService;
        const guard = yield* ReviewerGuardService;
        const vmManager = yield* BotVmManager;
        const bots = yield* registry.listBots();
        const blueprints = yield* registry.listBlueprints();
        const pending = yield* guard.listPending();
        const dockerProxyHealthy = yield* vmManager.checkDriverHealth();
        const publicUrl = Option.getOrNull(
          yield* readPublicUrl().pipe(Effect.orElseSucceed(() => Option.none<string>())),
        );
        if (flags.json) {
          yield* Console.log(
            yield* encodeDoctorJson({
              publicUrl,
              dockerProxyHealthy,
              botCount: bots.length,
              blueprintCount: blueprints.length,
              pendingApprovals: pending.length,
            }),
          );
          return;
        }
        yield* Console.log(`Hippo Doctor`);
        yield* Console.log(`  PUBLIC_URL: ${publicUrl ?? "not configured"}`);
        yield* Console.log(`  Docker proxy: ${dockerProxyHealthy ? "healthy" : "unreachable"}`);
        yield* Console.log(`  Bots loaded: ${bots.length}`);
        yield* Console.log(`  Blueprints discovered: ${blueprints.length}`);
        yield* Console.log(`  Pending approvals: ${pending.length}`);
      }).pipe(Effect.provide(makeHippoCliLayer(serverConfig)));
    }),
  ),
);

export const hippoCommand = Command.make("hippo").pipe(
  Command.withDescription("Hippo Code self-hosted control plane & Software Factory utilities."),
  Command.withSubcommands([pairingLinkCommand, botCommand, factoryCommand, doctorSubcommand]),
);
