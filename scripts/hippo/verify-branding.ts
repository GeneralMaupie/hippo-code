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

export class BrandingVerificationError extends Schema.TaggedError<BrandingVerificationError>()(
  "BrandingVerificationError",
  {
    failures: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Hippo branding verification failed:\n- ${this.failures.join("\n- ")}`;
  }
}

const REQUIRED_ICON_FILES = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "icon-192x192.png",
  "icon-512x512.png",
  "hippo-mark.svg",
] as const;

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function hasIcoSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  );
}

const verifyAssetsInDir = Effect.fn("verifyAssetsInDir")(function* (
  dirPath: string,
  label: string,
  failures: Array<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const fileName of REQUIRED_ICON_FILES) {
    const filePath = path.join(dirPath, fileName);
    if (!(yield* fs.exists(filePath))) {
      failures.push(`${label}: missing required asset ${fileName}`);
      continue;
    }

    const bytes = yield* fs.readFile(filePath);
    if (bytes.byteLength === 0) {
      failures.push(`${label}: empty asset ${fileName}`);
      continue;
    }

    if (fileName.endsWith(".png") && !hasPngSignature(bytes)) {
      failures.push(`${label}: invalid PNG signature in ${fileName}`);
    } else if (fileName.endsWith(".ico") && !hasIcoSignature(bytes)) {
      failures.push(`${label}: invalid ICO signature in ${fileName}`);
    } else if (fileName.endsWith(".svg")) {
      const svgText = new TextDecoder().decode(bytes);
      if (!svgText.includes("<svg")) {
        failures.push(`${label}: invalid SVG markup in ${fileName}`);
      }
    }
  }
});

const verifyBuiltHtml = Effect.fn("verifyBuiltHtml")(function* (
  indexPath: string,
  label: string,
  failures: Array<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(indexPath))) {
    failures.push(`${label}: missing ${indexPath}`);
    return;
  }

  const html = yield* fs.readFileString(indexPath);
  if (!html.includes(HIPPO_BRAND.appName)) {
    failures.push(`${label}: index.html does not contain "${HIPPO_BRAND.appName}"`);
  }
  if (html.includes("<title>T3 Code")) {
    failures.push(`${label}: index.html still contains "<title>T3 Code"`);
  }
  if (html.includes("T3 Code splash screen")) {
    failures.push(`${label}: index.html still contains "T3 Code splash screen"`);
  }
  if (html.includes('alt="T3 Code"')) {
    failures.push(`${label}: index.html still contains alt="T3 Code"`);
  }
});

const verifyTextBranding = Effect.fn("verifyTextBranding")(function* (
  filePath: string,
  label: string,
  requiredText: string,
  forbiddenPatterns: ReadonlyArray<string>,
  failures: Array<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(filePath))) {
    failures.push(`${label}: missing ${filePath}`);
    return;
  }

  const content = yield* fs.readFileString(filePath);
  if (!content.includes(requiredText)) {
    failures.push(`${label}: does not contain "${requiredText}"`);
  }
  for (const forbidden of forbiddenPatterns) {
    if (content.includes(forbidden)) {
      failures.push(`${label}: still contains forbidden string "${forbidden}"`);
    }
  }
});

export const verifyBranding = Effect.fn("verifyBranding")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("../..", import.meta.url));
  const failures: Array<string> = [];

  yield* verifyTextBranding(
    path.join(repoRoot, "README.md"),
    "README.md",
    HIPPO_BRAND.appName,
    ['<h1 align="center">T3 Code</h1>', "https://t3.codes"],
    failures,
  );
  yield* verifyTextBranding(
    path.join(repoRoot, "apps/web/public/manifest.webmanifest"),
    "apps/web/public/manifest.webmanifest",
    HIPPO_BRAND.appName,
    ["T3 Code"],
    failures,
  );

  const sourceAssetsDir = path.join(repoRoot, "hippo/brand/assets");
  yield* verifyAssetsInDir(sourceAssetsDir, "hippo/brand/assets", failures);

  const serverClientDir = path.join(repoRoot, "apps/server/dist/client");
  if (!(yield* fs.exists(serverClientDir))) {
    failures.push(`apps/server/dist/client: directory does not exist at ${serverClientDir}`);
  } else {
    yield* verifyBuiltHtml(
      path.join(serverClientDir, "index.html"),
      "apps/server/dist/client",
      failures,
    );
    yield* verifyTextBranding(
      path.join(serverClientDir, "manifest.webmanifest"),
      "apps/server/dist/client/manifest.webmanifest",
      HIPPO_BRAND.appName,
      ["T3 Code"],
      failures,
    );
    yield* verifyAssetsInDir(serverClientDir, "apps/server/dist/client", failures);
  }

  const webDistDir = path.join(repoRoot, "apps/web/dist");
  if (yield* fs.exists(webDistDir)) {
    yield* verifyBuiltHtml(path.join(webDistDir, "index.html"), "apps/web/dist", failures);
    yield* verifyTextBranding(
      path.join(webDistDir, "manifest.webmanifest"),
      "apps/web/dist/manifest.webmanifest",
      HIPPO_BRAND.appName,
      ["T3 Code"],
      failures,
    );
    yield* verifyAssetsInDir(webDistDir, "apps/web/dist", failures);
  }

  if (failures.length > 0) {
    return yield* new BrandingVerificationError({ failures });
  }

  yield* Console.log(
    `[hippo-brand] Verified ${HIPPO_BRAND.appName} branding and icon assets cleanly.`,
  );
});

const command = Command.make("verify-branding", {}, () => verifyBranding()).pipe(
  Command.withDescription("Verify Hippo Code branding and icon assets in built client outputs."),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
