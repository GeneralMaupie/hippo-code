import { type BotSpec, BotVmRecord } from "@hippo/factory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { BotVmDriver } from "./BotVmDriver.ts";

const DEFAULT_IDLE_STOP_MINUTES = 15;

const BotVmMapSchema = Schema.Record(Schema.String, BotVmRecord);
const BotVmMapJson = Schema.fromJsonString(BotVmMapSchema);

const decodeBotVmMapJson = Schema.decodeUnknownEffect(BotVmMapJson);
const encodeBotVmMapJson = Schema.encodeEffect(BotVmMapJson);

export class BotVmManagerError extends Schema.TaggedError<BotVmManagerError>()(
  "BotVmManagerError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isBotVmManagerError = Schema.is(BotVmManagerError);

export interface EnsureBotVmOptions {
  readonly runKey?: string;
  readonly workspacePath?: string;
  readonly pairingToken?: string;
  readonly controlPlaneUrl?: string;
}

export interface BotVmManagerShape {
  readonly listVms: () => Effect.Effect<ReadonlyArray<BotVmRecord>, BotVmManagerError>;
  readonly getVm: (botId: string) => Effect.Effect<Option.Option<BotVmRecord>, BotVmManagerError>;
  readonly ensureVm: (
    bot: BotSpec,
    options?: EnsureBotVmOptions,
  ) => Effect.Effect<BotVmRecord, BotVmManagerError>;
  readonly startVm: (
    bot: BotSpec,
    options?: EnsureBotVmOptions,
  ) => Effect.Effect<BotVmRecord, BotVmManagerError>;
  readonly stopVm: (botId: string) => Effect.Effect<Option.Option<BotVmRecord>, BotVmManagerError>;
  readonly removeVm: (botId: string) => Effect.Effect<boolean, BotVmManagerError>;
  readonly reapIdleVms: () => Effect.Effect<ReadonlyArray<string>, BotVmManagerError>;
  readonly cleanupOrphans: () => Effect.Effect<ReadonlyArray<string>, BotVmManagerError>;
  readonly checkDriverHealth: () => Effect.Effect<boolean>;
}

function nextIdleDeadline(now: DateTime.Utc, bot?: BotSpec): string | undefined {
  const minutes = bot?.vm.idleStopMinutes ?? DEFAULT_IDLE_STOP_MINUTES;
  if (minutes <= 0) {
    return undefined;
  }
  return DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(now) + minutes * 60_000));
}

export class BotVmManager extends Context.Service<BotVmManager, BotVmManagerShape>()(
  "t3/hippo/vm/BotVmManager",
) {
  static readonly layer = Layer.effect(
    BotVmManager,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* BotVmDriver;

      const stateDir = path.join(config.stateDir, "hippo");
      const vmsStatePath = path.join(stateDir, "vms.json");

      const wrapError =
        (operation: string, message: string) =>
        (cause: unknown): BotVmManagerError =>
          isBotVmManagerError(cause)
            ? cause
            : new BotVmManagerError({
                operation,
                message,
                cause,
              });

      const readState = Effect.fn("BotVmManager.readState")(function* () {
        const exists = yield* fs.exists(vmsStatePath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return {} as typeof BotVmMapSchema.Type;
        }
        const raw = yield* fs
          .readFileString(vmsStatePath)
          .pipe(Effect.mapError(wrapError("readState", `Failed to read ${vmsStatePath}.`)));
        return yield* decodeBotVmMapJson(raw).pipe(
          Effect.mapError(wrapError("readState", `Invalid VM state JSON in ${vmsStatePath}.`)),
        );
      });

      const writeState = Effect.fn("BotVmManager.writeState")(function* (
        state: typeof BotVmMapSchema.Type,
      ) {
        yield* fs
          .makeDirectory(stateDir, { recursive: true })
          .pipe(Effect.mapError(wrapError("writeState", `Failed to create ${stateDir}.`)));
        const encoded = yield* encodeBotVmMapJson(state).pipe(
          Effect.mapError(wrapError("writeState", `Failed to encode VM state JSON.`)),
        );
        yield* fs
          .writeFileString(vmsStatePath, `${encoded}\n`)
          .pipe(Effect.mapError(wrapError("writeState", `Failed to write ${vmsStatePath}.`)));
      });

      const listVms = Effect.fn("BotVmManager.listVms")(function* () {
        const state = yield* readState();
        return Object.values(state).toSorted((left, right) =>
          left.botId.localeCompare(right.botId),
        );
      });

      const getVm = Effect.fn("BotVmManager.getVm")(function* (botId: string) {
        const state = yield* readState();
        const found = state[botId];
        return found !== undefined ? Option.some(found) : Option.none<BotVmRecord>();
      });

      const stopAndMaybeRemove = Effect.fn("BotVmManager.stopAndMaybeRemove")(function* (
        record: BotVmRecord,
        forceRemove: boolean,
      ) {
        if (record.containerId === undefined) {
          return;
        }
        yield* driver
          .stopVm(record.containerId)
          .pipe(Effect.mapError(wrapError("stopVm", `Failed to stop VM ${record.vmId}.`)));
        if (forceRemove) {
          yield* driver
            .removeVm(record.containerId, { force: true })
            .pipe(Effect.mapError(wrapError("removeVm", `Failed to remove VM ${record.vmId}.`)));
        }
      });

      const startVm = Effect.fn("BotVmManager.startVm")(function* (
        bot: BotSpec,
        options?: EnsureBotVmOptions,
      ) {
        const now = yield* DateTime.now;
        const state = { ...(yield* readState()) };
        const existing = state[bot.id];

        if (bot.vm.mode === "host") {
          const hostRecord: BotVmRecord = {
            vmId: `host-${bot.id}`,
            botId: bot.id,
            mode: "host",
            driver: driver.kind,
            status: "running",
            lastActivityAt: DateTime.formatIso(now),
            ...(options?.runKey !== undefined ? { runKey: options.runKey } : {}),
          };
          state[bot.id] = hostRecord;
          yield* writeState(state);
          return hostRecord;
        }

        if (existing?.containerId !== undefined) {
          if (bot.vm.mode === "ephemeral") {
            yield* stopAndMaybeRemove(existing, true).pipe(Effect.ignore);
          } else {
            // Remove stale exited container so name stays reusable for dedicated/shared bots.
            const inspected = yield* driver
              .inspectVm(existing.containerId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(inspected) && inspected.value.status === "running") {
              const updated: BotVmRecord = {
                ...existing,
                status: "running",
                lastActivityAt: DateTime.formatIso(now),
                ...(nextIdleDeadline(now, bot) !== undefined
                  ? { idleDeadlineAt: nextIdleDeadline(now, bot) }
                  : {}),
                ...(options?.runKey !== undefined ? { runKey: options.runKey } : {}),
              };
              state[bot.id] = updated;
              yield* writeState(state);
              return updated;
            }
            yield* driver.removeVm(existing.containerId, { force: true }).pipe(Effect.ignore);
          }
        }

        const started = yield* driver
          .startVm({
            bot,
            ...(options?.runKey !== undefined ? { runKey: options.runKey } : {}),
            ...(options?.workspacePath !== undefined
              ? { workspacePath: options.workspacePath }
              : {}),
            ...(options?.pairingToken !== undefined ? { pairingToken: options.pairingToken } : {}),
            ...(options?.controlPlaneUrl !== undefined
              ? { controlPlaneUrl: options.controlPlaneUrl }
              : {}),
          })
          .pipe(
            Effect.mapError(
              wrapError("startVm", `Failed to start VM container for bot ${bot.id}.`),
            ),
          );

        state[bot.id] = started;
        yield* writeState(state);
        return started;
      });

      const ensureVm = Effect.fn("BotVmManager.ensureVm")(function* (
        bot: BotSpec,
        options?: EnsureBotVmOptions,
      ) {
        if (bot.vm.mode === "host" || bot.vm.mode === "ephemeral") {
          return yield* startVm(bot, options);
        }

        const state = { ...(yield* readState()) };
        const existing = state[bot.id];
        if (existing?.containerId !== undefined) {
          const inspected = yield* driver
            .inspectVm(existing.containerId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(inspected) && inspected.value.status === "running") {
            const now = yield* DateTime.now;
            const idleDeadlineAt = nextIdleDeadline(now, bot);
            const refreshed: BotVmRecord = {
              ...existing,
              status: "running",
              lastActivityAt: DateTime.formatIso(now),
              ...(idleDeadlineAt !== undefined ? { idleDeadlineAt } : {}),
              ...(options?.runKey !== undefined ? { runKey: options.runKey } : {}),
            };
            state[bot.id] = refreshed;
            yield* writeState(state);
            return refreshed;
          }
        }

        return yield* startVm(bot, options);
      });

      const stopVm = Effect.fn("BotVmManager.stopVm")(function* (botId: string) {
        const state = { ...(yield* readState()) };
        const existing = state[botId];
        if (existing === undefined) {
          return Option.none<BotVmRecord>();
        }

        const isEphemeral = existing.mode === "ephemeral";
        if (existing.mode !== "host" && existing.containerId !== undefined) {
          yield* stopAndMaybeRemove(existing, isEphemeral);
        }

        const now = yield* DateTime.now;
        const { idleDeadlineAt: _droppedDeadline, containerId: existingCid, ...rest } = existing;
        const updated: BotVmRecord = {
          ...rest,
          ...(isEphemeral || existingCid === undefined ? {} : { containerId: existingCid }),
          status: "stopped",
          lastActivityAt: DateTime.formatIso(now),
        };
        state[botId] = updated;
        yield* writeState(state);
        return Option.some(updated);
      });

      const removeVm = Effect.fn("BotVmManager.removeVm")(function* (botId: string) {
        const state = { ...(yield* readState()) };
        const existing = state[botId];
        if (existing === undefined) {
          return false;
        }
        if (existing.containerId !== undefined) {
          yield* stopAndMaybeRemove(existing, true);
        }
        delete state[botId];
        yield* writeState(state);
        return true;
      });

      const reapIdleVms = Effect.fn("BotVmManager.reapIdleVms")(function* () {
        const state = { ...(yield* readState()) };
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const reapedBotIds: Array<string> = [];

        for (const [botId, record] of Object.entries(state)) {
          if (
            record.status !== "running" ||
            record.mode === "host" ||
            record.idleDeadlineAt === undefined
          ) {
            continue;
          }
          const deadline = DateTime.make(record.idleDeadlineAt);
          if (Option.isNone(deadline)) {
            continue;
          }
          if (nowMs < DateTime.toEpochMillis(deadline.value)) {
            continue;
          }

          const isEphemeral = record.mode === "ephemeral";
          if (record.containerId !== undefined) {
            yield* stopAndMaybeRemove(record, isEphemeral);
          }

          const { idleDeadlineAt: _droppedDeadline, containerId: existingCid, ...rest } = record;
          state[botId] = {
            ...rest,
            ...(isEphemeral || existingCid === undefined ? {} : { containerId: existingCid }),
            status: "stopped",
            lastActivityAt: DateTime.formatIso(now),
          };
          reapedBotIds.push(botId);
        }

        if (reapedBotIds.length > 0) {
          yield* writeState(state);
        }
        return reapedBotIds;
      });

      const cleanupOrphans = Effect.fn("BotVmManager.cleanupOrphans")(function* () {
        const state = yield* readState();
        const trackedContainers = new Set(
          Object.values(state)
            .map((vm) => vm.containerId)
            .filter((id): id is string => id !== undefined),
        );
        const managed = yield* driver
          .listManagedVms()
          .pipe(Effect.mapError(wrapError("cleanupOrphans", "Failed to list managed Docker VMs.")));

        const removed: Array<string> = [];
        for (const container of managed) {
          if (!trackedContainers.has(container.containerId)) {
            yield* driver.removeVm(container.containerId, { force: true }).pipe(Effect.ignore);
            removed.push(container.containerId);
          }
        }
        return removed;
      });

      const checkDriverHealth = Effect.fn("BotVmManager.checkDriverHealth")(function* () {
        return yield* driver.isAvailable();
      });

      yield* reapIdleVms().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Hippo BotVmManager idle reaper failed", { cause }),
        ),
        Effect.repeat(Schedule.spaced("60 seconds")),
        Effect.forkScoped,
      );

      return BotVmManager.of({
        listVms,
        getVm,
        ensureVm,
        startVm,
        stopVm,
        removeVm,
        reapIdleVms,
        cleanupOrphans,
        checkDriverHealth,
      });
    }),
  );
}
