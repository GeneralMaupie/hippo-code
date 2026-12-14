import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BotVmDriver, BotVmDriverError } from "./BotVmDriver.ts";

const unsupported = (operation: string) =>
  new BotVmDriverError({
    operation,
    message: "SSH Bot VM driver is planned for Phase 2.",
  });

export const SshBotVmDriver = {
  layer: Layer.succeed(
    BotVmDriver,
    BotVmDriver.of({
      kind: "ssh",
      isAvailable: Effect.fn("SshBotVmDriver.isAvailable")(() => Effect.succeed(false)),
      startVm: Effect.fn("SshBotVmDriver.startVm")(function* () {
        return yield* unsupported("startVm");
      }),
      stopVm: Effect.fn("SshBotVmDriver.stopVm")(function* () {
        return yield* unsupported("stopVm");
      }),
      removeVm: Effect.fn("SshBotVmDriver.removeVm")(function* () {
        return yield* unsupported("removeVm");
      }),
      inspectVm: Effect.fn("SshBotVmDriver.inspectVm")(function* () {
        return yield* unsupported("inspectVm");
      }),
      listManagedVms: Effect.fn("SshBotVmDriver.listManagedVms")(function* () {
        return yield* unsupported("listManagedVms");
      }),
    }),
  ),
};
