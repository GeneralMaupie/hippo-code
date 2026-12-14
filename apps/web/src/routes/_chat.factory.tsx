import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import { FactoryPage, type FactorySearch, type FactoryTab } from "../hippo/factory/FactoryPage";

const PARAM_MAX = 200;
const paramGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const sliceParam = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  let sliced = value;
  if (value.length > PARAM_MAX) {
    let end = 0;
    for (const { index, segment } of paramGraphemes.segment(value)) {
      if (index + segment.length > PARAM_MAX) break;
      end = index + segment.length;
    }
    if (!value.slice(0, end).trim()) {
      end = splitsSurrogatePair(value, PARAM_MAX) ? PARAM_MAX - 1 : PARAM_MAX;
    }
    sliced = value.slice(0, end);
  }
  return sliced.trim() ? sliced : undefined;
};

const readFactoryTab = (value: unknown): FactoryTab | undefined => {
  if (value === "bots" || value === "runs" || value === "approvals" || value === "blueprints") {
    return value;
  }
  return undefined;
};

function FactoryRouteView() {
  const search = Route.useSearch();
  return <FactoryPage search={search} />;
}

export const Route = createFileRoute("/_chat/factory")({
  validateSearch: (raw: Record<string, unknown>): FactorySearch => {
    const tab = readFactoryTab(raw.tab);
    const bot = sliceParam(raw.bot);
    const run = sliceParam(raw.run);
    const connect = raw.connect === true || raw.connect === "true" ? true : undefined;
    return {
      ...(tab !== undefined ? { tab } : {}),
      ...(bot !== undefined ? { bot } : {}),
      ...(run !== undefined ? { run } : {}),
      ...(connect !== undefined ? { connect } : {}),
    };
  },
  component: FactoryRouteView,
});
