import type { Plugin } from "vite-plus";

const TARGET_TEXT = "T3 Code";
const REPLACEMENT_TEXT = "Hippo Code";

export function hippoRebrandPlugin(): Plugin {
  let enabled = true;

  return {
    name: "hippo:rebrand-copy",
    configResolved(config) {
      enabled = config.mode !== "test";
    },
    transform(code, id) {
      if (!enabled) {
        return null;
      }

      const cleanId = id.split("?", 1)[0] ?? id;
      const normalized = cleanId.replaceAll("\\", "/");
      if (
        !normalized.includes("/apps/web/src/") ||
        normalized.includes("/node_modules/") ||
        normalized.includes("/apps/web/src/hippo/")
      ) {
        return null;
      }

      const isTranslationJson =
        normalized.includes("/apps/web/src/i18n/translations/") && normalized.endsWith(".json");
      const isSourceModule = /\.(?:ts|tsx|js|jsx)$/u.test(normalized);
      if ((!isTranslationJson && !isSourceModule) || !code.includes(TARGET_TEXT)) {
        return null;
      }

      return {
        code: code.replaceAll(TARGET_TEXT, REPLACEMENT_TEXT),
        map: null,
      };
    },
  };
}
