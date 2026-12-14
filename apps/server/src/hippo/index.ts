import * as Layer from "effect/Layer";

import { BotRegistryService } from "./bots/BotRegistryService.ts";
import { ReviewerGuardService } from "./guard/ReviewerGuardService.ts";
import { BotVmManager } from "./vm/BotVmManager.ts";
import { DockerBotVmDriver } from "./vm/DockerBotVmDriver.ts";

export { BotRegistryService } from "./bots/BotRegistryService.ts";
export {
  clearAllBotThreads,
  clearBotThread,
  getBotIdForThread,
  getHippoBotIdFromCurrentFiber,
  isHippoBotInvocation,
  registerBotThread,
} from "./bots/BotThreadContext.ts";
export { ReviewerGuardService } from "./guard/ReviewerGuardService.ts";
export { BotVmDriver } from "./vm/BotVmDriver.ts";
export { DockerBotVmDriver } from "./vm/DockerBotVmDriver.ts";
export { SshBotVmDriver } from "./vm/SshBotVmDriver.ts";
export { BotVmManager } from "./vm/BotVmManager.ts";
export { HippoBotHandlers, HippoBotToolkit } from "./mcp/HippoBotToolkit.ts";
export { HippoHttp, layerHippoRoutes } from "./http/hippoRoutes.ts";
export { layerInstallerRoutes } from "./http/installerRoutes.ts";

export const layerHippoServices = Layer.mergeAll(
  BotRegistryService.layer,
  ReviewerGuardService.layer,
  BotVmManager.layer.pipe(Layer.provide(DockerBotVmDriver.layer)),
);
