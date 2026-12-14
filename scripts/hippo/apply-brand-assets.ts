#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";

import { HIPPO_BRAND } from "../../hippo/brand/config.ts";

export class BrandAssetSourceMissingError extends Schema.TaggedError<BrandAssetSourceMissingError>()(
  "BrandAssetSourceMissingError",
  {
    sourceDir: Schema.String,
  },
) {
  override get message(): string {
    return `Hippo brand assets directory not found at '${this.sourceDir}'.`;
  }
}

const TARGET_RELATIVE_DIRS = ["apps/web/dist", "apps/server/dist/client"] as const;

export function rewriteBuiltHtmlForHippo(html: string): string {
  return html
    .replace(/<title>T3 Code([^<]*)<\/title>/g, `<title>${HIPPO_BRAND.appName}$1</title>`)
    .replaceAll("T3 Code splash screen", `${HIPPO_BRAND.appName} splash screen`)
    .replaceAll('alt="T3 Code"', `alt="${HIPPO_BRAND.appName}"`);
}

export const applyBrandAssetsToDirectory = Effect.fn("applyBrandAssetsToDirectory")(function* (
  sourceDir: string,
  targetDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  if (!(yield* fs.exists(targetDir))) {
    return false;
  }

  const entries = yield* fs.readDirectory(sourceDir);
  yield* Effect.forEach(
    entries,
    Effect.fn("applyBrandAssets.copyEntry")(function* (entry) {
      const sourceFile = path.join(sourceDir, entry);
      const stat = yield* fs.stat(sourceFile);
      if (stat.type !== "File") {
        return;
      }
      const targetFile = path.join(targetDir, entry);
      yield* fs.copyFile(sourceFile, targetFile);
    }),
    { concurrency: "unbounded" },
  );

  const indexPath = path.join(targetDir, "index.html");
  if (yield* fs.exists(indexPath)) {
    const html = yield* fs.readFileString(indexPath);
    const rewritten = rewriteBuiltHtmlForHippo(html);
    if (rewritten !== html) {
      yield* fs.writeFileString(indexPath, rewritten);
    }
  }

  return true;
});

export const applyBrandAssets = Effect.fn("applyBrandAssets")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("../..", import.meta.url));
  const sourceDir = path.join(repoRoot, "hippo/brand/assets");

  if (!(yield* fs.exists(sourceDir))) {
    return yield* new BrandAssetSourceMissingError({ sourceDir });
  }

  const appliedDirs: Array<string> = [];
  for (const relativeDir of TARGET_RELATIVE_DIRS) {
    const targetDir = path.join(repoRoot, relativeDir);
    const applied = yield* applyBrandAssetsToDirectory(sourceDir, targetDir);
    if (applied) {
      appliedDirs.push(relativeDir);
    }
  }

  if (appliedDirs.length === 0) {
    yield* Console.log("[hippo-brand] No built client directories found; skipped.");
    return;
  }

  yield* Console.log(`[hippo-brand] Applied Hippo Code brand assets to: ${appliedDirs.join(", ")}`);
});

const command = Command.make("apply-brand-assets", {}, () => applyBrandAssets()).pipe(
  Command.withDescription("Copy Hippo Code brand assets into built client output directories."),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
