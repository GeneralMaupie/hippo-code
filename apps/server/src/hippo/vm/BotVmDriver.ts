import type { BotSpec, BotVmDriverKind, BotVmRecord } from "@hippo/factory";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export class BotVmDriverError extends Schema.TaggedError<BotVmDriverError>()("BotVmDriverError", {
  operation: Schema.String,
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface BotVmStartRequest {
  readonly bot: BotSpec;
  readonly runKey?: string;
  readonly workspacePath?: string;
  readonly pairingToken?: string;
  readonly controlPlaneUrl?: string;
}

export interface BotVmInspectResult {
  readonly containerId: string;
  readonly botId?: string;
  readonly vmId?: string;
  readonly status: BotVmRecord["status"];
  readonly endpointUrl?: string;
  readonly browserStreamUrl?: string;
  readonly startedAt?: string;
}

export interface BotVmDriverShape {
  readonly kind: BotVmDriverKind;
  readonly isAvailable: () => Effect.Effect<boolean>;
  readonly startVm: (request: BotVmStartRequest) => Effect.Effect<BotVmRecord, BotVmDriverError>;
  readonly stopVm: (containerId: string) => Effect.Effect<void, BotVmDriverError>;
  readonly removeVm: (
    containerId: string,
    options?: { readonly force?: boolean },
  ) => Effect.Effect<void, BotVmDriverError>;
  readonly inspectVm: (
    containerId: string,
  ) => Effect.Effect<Option.Option<BotVmInspectResult>, BotVmDriverError>;
  readonly listManagedVms: () => Effect.Effect<ReadonlyArray<BotVmInspectResult>, BotVmDriverError>;
}

export class BotVmDriver extends Context.Service<BotVmDriver, BotVmDriverShape>()(
  "t3/hippo/vm/BotVmDriver",
) {}
