import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";

import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";

const botThreadMap = new Map<string, string>();

export function registerBotThread(threadId: string, botId: string): void {
  const normalizedThreadId = threadId.trim();
  const normalizedBotId = botId.trim();
  if (normalizedThreadId.length === 0 || normalizedBotId.length === 0) {
    return;
  }
  botThreadMap.set(normalizedThreadId, normalizedBotId);
}

export function getBotIdForThread(threadId: string): string | undefined {
  return botThreadMap.get(threadId);
}

export function clearBotThread(threadId: string): void {
  botThreadMap.delete(threadId);
}

export function clearAllBotThreads(): void {
  botThreadMap.clear();
}

export function getHippoBotIdFromCurrentFiber(): string | undefined {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  const threadId = scope?.thread?.threadId;
  if (threadId === undefined) {
    return undefined;
  }
  return botThreadMap.get(threadId);
}

/**
 * `McpSchema.EnabledWhen` predicate exposing Hippo factory MCP tools strictly to
 * registered bot threads. Human threads and un-scoped sessions receive false.
 */
export const isHippoBotInvocation = (): boolean => getHippoBotIdFromCurrentFiber() !== undefined;
