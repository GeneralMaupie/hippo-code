import type * as WorkflowApi from "../../apps/server/src/workflows/api.ts";

declare global {
  const T3: Omit<typeof WorkflowApi, "Duration" | "Effect" | "Option" | "Schedule" | "Schema">;
  const Effect: typeof WorkflowApi.Effect;
  const Schema: typeof WorkflowApi.Schema;
  namespace Schema {
    type Json = typeof WorkflowApi.Schema.Json.Type;
  }
  const Option: typeof WorkflowApi.Option;
  const Duration: typeof WorkflowApi.Duration;
  const Schedule: typeof WorkflowApi.Schedule;
}

export type { WorkflowApi };
