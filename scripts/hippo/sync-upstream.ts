#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const UPSTREAM_FALLBACK_URL = "https://github.com/pingdotgg/t3code.git";
const UPSTREAM_VERSION_FILE = ".hippo-upstream-version";
const PATCH_MAP_PATH = "hippo/PATCH_MAP.md";
const STABLE_SEMVER_TAG_REGEX = /^v(\d+)\.(\d+)\.(\d+)$/;
const EXPLICIT_TAG_REGEX = /^v(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;

const DOCUMENTED_PATCH_MAP_FILES = new Set<string>([
  "README.md",
  "CONTRIBUTING.md",
  "apps/web/index.html",
  "apps/web/package.json",
  "apps/web/public/manifest.webmanifest",
  "apps/web/vite.config.ts",
  "apps/web/src/branding.ts",
  "apps/web/src/index.css",
  "apps/web/src/legalLinks.ts",
  "apps/web/src/lib/bootError.ts",
  "apps/web/src/routeTree.gen.ts",
  "apps/web/src/connection/clientMetadata.ts",
  "apps/web/src/components/GitHubStarPrompt.tsx",
  "apps/web/src/components/InstallT3Commands.tsx",
  "apps/web/src/components/T3AppIcon.tsx",
  "apps/web/src/components/T3Wordmark.tsx",
  "apps/web/src/components/desktopUpdate.logic.ts",
  "apps/web/src/components/onboarding/WelcomePage.tsx",
  "apps/web/src/components/settings/MultipleAccountsNote.tsx",
  "apps/web/src/components/settings/ThemePreviewCircles.tsx",
  "apps/web/src/components/sidebar/SidebarChrome.tsx",
  "apps/web/src/components/sidebar/mainAppLocation.ts",
  "apps/web/src/components/workflows/WorkflowInbox.tsx",
  "apps/server/package.json",
  "apps/server/src/binCli.ts",
  "apps/server/src/cli/config.ts",
  "apps/server/src/cli/install.ts",
  "apps/server/src/cli/pair.ts",
  "apps/server/src/cli/server.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/project/ManagedProjectFolders.ts",
  "apps/server/src/server.ts",
  "apps/server/src/telemetry/AnalyticsService.ts",
  "apps/server/src/triage/TriageService.ts",
  "pnpm-lock.yaml",
]);

interface SemverParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export class SyncUpstreamVersionError extends Schema.TaggedError<SyncUpstreamVersionError>()(
  "SyncUpstreamVersionError",
  {
    messageText: Schema.String,
  },
) {
  override get message(): string {
    return this.messageText;
  }
}

export class SyncUpstreamGitError extends Schema.TaggedError<SyncUpstreamGitError>()(
  "SyncUpstreamGitError",
  {
    command: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    stderr: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const detail = this.stderr ? `: ${this.stderr.trim()}` : "";
    const code = this.exitCode === undefined ? "" : ` (exit ${this.exitCode})`;
    return `Git command '${this.command}' failed${code}${detail}`;
  }
}

const collectStreamAsString = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

function parseStableTag(tag: string): SemverParts | undefined {
  const match = STABLE_SEMVER_TAG_REGEX.exec(tag.trim());
  if (!match) return undefined;
  const [, major, minor, patch] = match;
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
  };
}

function compareSemver(left: SemverParts, right: SemverParts): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseLsRemoteTags(stdout: string): ReadonlyArray<string> {
  const tags = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const ref = parts[1];
    if (!ref || !ref.startsWith("refs/tags/") || ref.endsWith("^{}")) continue;
    tags.add(ref.slice("refs/tags/".length));
  }
  return Array.from(tags);
}

function buildConflictMarkdown(report: {
  readonly currentVersion: string;
  readonly targetTag: string;
  readonly branchName: string;
  readonly remoteSource: string;
  readonly timestamp: string;
  readonly conflictedFiles: ReadonlyArray<string>;
  readonly patchMapHookConflicts: ReadonlyArray<string>;
}): string {
  const fileLines = report.conflictedFiles
    .map((file) => {
      const marker = DOCUMENTED_PATCH_MAP_FILES.has(file)
        ? " (documented hook in `hippo/PATCH_MAP.md`)"
        : "";
      return `- \`${file}\`${marker}`;
    })
    .join("\n");

  return [
    `# Upstream Sync Conflict: ${report.currentVersion} -> ${report.targetTag}`,
    "",
    `- **Branch:** \`${report.branchName}\``,
    `- **Remote source:** \`${report.remoteSource}\``,
    `- **Timestamp:** \`${report.timestamp}\``,
    `- **Patch map reference:** [${PATCH_MAP_PATH}](${PATCH_MAP_PATH})`,
    "",
    "## Conflicted Files",
    "",
    fileLines || "- (none reported)",
    "",
    "## Resolution Steps",
    "",
    `1. Checkout \`${report.branchName}\` and merge \`${report.targetTag}\` (\`git merge --no-edit ${report.targetTag}\`).`,
    `2. Review each conflicted file against [${PATCH_MAP_PATH}](${PATCH_MAP_PATH}) so all Hippo Code hooks, branding, and telemetry guards remain intact.`,
    `3. Update \`${UPSTREAM_VERSION_FILE}\` to \`${report.targetTag}\`.`,
    "4. Run verification before merging:",
    "   - `vp run check`",
    "   - `vp test run packages/hippo-factory apps/server/src/hippo apps/server/src/telemetry/AnalyticsService.test.ts`",
    "   - `vp run --filter t3 build && node scripts/hippo/apply-brand-assets.ts && node scripts/hippo/verify-branding.ts`",
    "",
  ].join("\n");
}

const runGitCapture = Effect.fn("syncUpstream.runGitCapture")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cmdLabel = `git ${args.join(" ")}`;
  const child = yield* spawner.spawn(ChildProcess.make("git", args, { cwd })).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamGitError({
          command: cmdLabel,
          cause,
        }),
    ),
  );

  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      collectStreamAsString(child.stdout),
      collectStreamAsString(child.stderr),
      child.exitCode.pipe(Effect.map(Number)),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.mapError(
      (cause) =>
        new SyncUpstreamGitError({
          command: cmdLabel,
          cause,
        }),
    ),
  );

  return { stdout, stderr, exitCode, cmdLabel } as const;
});

const runGitChecked = Effect.fn("syncUpstream.runGitChecked")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const result = yield* runGitCapture(cwd, args);
  if (result.exitCode !== 0) {
    return yield* new SyncUpstreamGitError({
      command: result.cmdLabel,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return result.stdout;
});

const resolveUpstreamSource = Effect.fn("syncUpstream.resolveUpstreamSource")(function* (
  cwd: string,
) {
  const remoteResult = yield* runGitCapture(cwd, ["remote", "get-url", "upstream"]);
  if (remoteResult.exitCode === 0 && remoteResult.stdout.trim().length > 0) {
    return "upstream" as const;
  }
  return UPSTREAM_FALLBACK_URL;
});

const listRemoteTagsReadOnly = Effect.fn("syncUpstream.listRemoteTagsReadOnly")(function* (
  cwd: string,
  preferredSource: string,
) {
  const primary = yield* runGitCapture(cwd, ["ls-remote", "--tags", "--refs", preferredSource]);
  if (primary.exitCode === 0) {
    return {
      remoteSource: preferredSource,
      tags: parseLsRemoteTags(primary.stdout),
    } as const;
  }

  if (preferredSource !== UPSTREAM_FALLBACK_URL) {
    const fallback = yield* runGitCapture(cwd, [
      "ls-remote",
      "--tags",
      "--refs",
      UPSTREAM_FALLBACK_URL,
    ]);
    if (fallback.exitCode === 0) {
      return {
        remoteSource: UPSTREAM_FALLBACK_URL,
        tags: parseLsRemoteTags(fallback.stdout),
      } as const;
    }
  }

  return yield* new SyncUpstreamGitError({
    command: primary.cmdLabel,
    exitCode: primary.exitCode,
    stderr: primary.stderr,
  });
});

const fetchTagsFromUpstream = Effect.fn("syncUpstream.fetchTagsFromUpstream")(function* (
  cwd: string,
  preferredSource: string,
) {
  const primary = yield* runGitCapture(cwd, ["fetch", preferredSource, "--tags", "--quiet"]);
  let usedSource = preferredSource;

  if (primary.exitCode !== 0) {
    if (preferredSource === UPSTREAM_FALLBACK_URL) {
      return yield* new SyncUpstreamGitError({
        command: primary.cmdLabel,
        exitCode: primary.exitCode,
        stderr: primary.stderr,
      });
    }
    const fallback = yield* runGitCapture(cwd, [
      "fetch",
      UPSTREAM_FALLBACK_URL,
      "--tags",
      "--quiet",
    ]);
    if (fallback.exitCode !== 0) {
      return yield* new SyncUpstreamGitError({
        command: fallback.cmdLabel,
        exitCode: fallback.exitCode,
        stderr: fallback.stderr,
      });
    }
    usedSource = UPSTREAM_FALLBACK_URL;
  }

  const tagListStdout = yield* runGitChecked(cwd, ["tag", "--list"]);
  const tags = tagListStdout.split(/\r?\n/).map(String.trim).filter(String.isNonEmpty);
  return { remoteSource: usedSource, tags } as const;
});

function selectHighestStableTag(tags: ReadonlyArray<string>): string | undefined {
  const parsed = tags
    .map((tag) => ({ tag, semver: parseStableTag(tag) }))
    .filter((entry): entry is { tag: string; semver: SemverParts } => entry.semver !== undefined)
    .toSorted((left, right) => compareSemver(right.semver, left.semver));
  return parsed[0]?.tag;
}

export const syncUpstream = Effect.fn("syncUpstream")(function* (options: {
  readonly tag: Option.Option<string>;
  readonly dryRun: boolean;
  readonly reportDir: Option.Option<string>;
  readonly abortOnConflict: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("../..", import.meta.url));
  const versionFilePath = path.join(repoRoot, UPSTREAM_VERSION_FILE);

  if (!(yield* fs.exists(versionFilePath))) {
    return yield* new SyncUpstreamVersionError({
      messageText: `Missing ${UPSTREAM_VERSION_FILE} at ${versionFilePath}.`,
    });
  }

  const currentVersion = (yield* fs.readFileString(versionFilePath)).trim();
  const currentSemver = parseStableTag(currentVersion);
  if (!currentSemver) {
    return yield* new SyncUpstreamVersionError({
      messageText: `Invalid ${UPSTREAM_VERSION_FILE} contents "${currentVersion}"; expected vX.Y.Z.`,
    });
  }

  const preferredSource = yield* resolveUpstreamSource(repoRoot);
  const { remoteSource, tags } = options.dryRun
    ? yield* listRemoteTagsReadOnly(repoRoot, preferredSource)
    : yield* fetchTagsFromUpstream(repoRoot, preferredSource);

  const explicitTag = Option.getOrUndefined(options.tag)?.trim();
  const targetTag =
    explicitTag && explicitTag.length > 0 ? explicitTag : selectHighestStableTag(tags);

  if (!targetTag) {
    return yield* new SyncUpstreamVersionError({
      messageText: `No stable upstream tags matching ${STABLE_SEMVER_TAG_REGEX.source} were found.`,
    });
  }

  if (explicitTag && explicitTag.length > 0) {
    if (!EXPLICIT_TAG_REGEX.test(explicitTag)) {
      return yield* new SyncUpstreamVersionError({
        messageText: `Invalid --tag "${explicitTag}"; expected a vX.Y.Z tag.`,
      });
    }
    if (!tags.includes(explicitTag)) {
      return yield* new SyncUpstreamVersionError({
        messageText: `Target tag "${explicitTag}" was not found on ${remoteSource}.`,
      });
    }
  }

  const targetSemver = parseStableTag(targetTag);
  const branchName = `sync/t3code-${targetTag}`;
  const isUpToDate =
    targetTag === currentVersion ||
    (!(explicitTag && explicitTag.length > 0) &&
      targetSemver !== undefined &&
      compareSemver(targetSemver, currentSemver) <= 0);

  if (isUpToDate) {
    yield* Console.log(
      formatJson({
        status: "up-to-date",
        dryRun: options.dryRun,
        currentVersion,
        targetTag,
        needsUpdate: false,
        remoteSource,
        branchName,
      }),
    );
    return;
  }

  if (options.dryRun) {
    yield* Console.log(
      formatJson({
        status: "update-available",
        dryRun: true,
        currentVersion,
        targetTag,
        needsUpdate: true,
        remoteSource,
        branchName,
      }),
    );
    return;
  }

  const dirtyStatus = (yield* runGitChecked(repoRoot, ["status", "--porcelain"])).trim();
  if (dirtyStatus.length > 0) {
    return yield* new SyncUpstreamVersionError({
      messageText: "Working tree must be clean before merging an upstream release tag.",
    });
  }

  yield* runGitChecked(repoRoot, ["checkout", "-B", branchName]);
  const mergeResult = yield* runGitCapture(repoRoot, ["merge", "--no-edit", targetTag]);

  if (mergeResult.exitCode === 0) {
    yield* fs.writeFileString(versionFilePath, `${targetTag}\n`);
    yield* runGitChecked(repoRoot, ["add", UPSTREAM_VERSION_FILE]);
    yield* runGitChecked(repoRoot, [
      "commit",
      "-m",
      `chore(sync): update ${UPSTREAM_VERSION_FILE} to ${targetTag}`,
    ]);

    yield* Console.log(
      formatJson({
        status: "merged",
        dryRun: false,
        currentVersion,
        targetTag,
        needsUpdate: true,
        remoteSource,
        branchName,
      }),
    );
    return;
  }

  const conflictedStdout = yield* runGitChecked(repoRoot, [
    "diff",
    "--name-only",
    "--diff-filter=U",
  ]);
  const conflictedFiles = conflictedStdout
    .split(/\r?\n/)
    .map(String.trim)
    .filter(String.isNonEmpty);
  const patchMapHookConflicts = conflictedFiles.filter((file) =>
    DOCUMENTED_PATCH_MAP_FILES.has(file),
  );
  const timestamp = DateTime.formatIso(yield* DateTime.now);

  const reportDir = Option.getOrElse(options.reportDir, () =>
    path.join(repoRoot, ".hippo/sync-reports"),
  );
  yield* fs.makeDirectory(reportDir, { recursive: true });

  const reportJsonPath = path.join(reportDir, "conflict-report.json");
  const reportMdPath = path.join(reportDir, "conflict-report.md");

  const conflictReport = {
    status: "conflict" as const,
    dryRun: false,
    currentVersion,
    targetTag,
    needsUpdate: true,
    remoteSource,
    branchName,
    timestamp,
    patchMapPath: PATCH_MAP_PATH,
    conflictedFiles,
    patchMapHookConflicts,
    reportJsonPath,
    reportMdPath,
  };

  yield* fs.writeFileString(reportJsonPath, `${formatJson(conflictReport)}\n`);
  yield* fs.writeFileString(
    reportMdPath,
    buildConflictMarkdown({
      currentVersion,
      targetTag,
      branchName,
      remoteSource,
      timestamp,
      conflictedFiles,
      patchMapHookConflicts,
    }),
  );

  if (options.abortOnConflict) {
    yield* runGitCapture(repoRoot, ["merge", "--abort"]);
  }

  yield* Console.log(formatJson(conflictReport));
  yield* Effect.sync(() => {
    process.exitCode = 2;
  });
});

const command = Command.make(
  "sync-upstream",
  {
    tag: Flag.String("tag").pipe(
      Flag.withDescription("Explicit upstream release tag to merge (for example v0.1.17)."),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Resolve target tag and emit JSON summary without modifying git."),
      Flag.withDefault(false),
    ),
    reportDir: Flag.String("report-dir").pipe(
      Flag.withDescription("Directory to write conflict JSON and Markdown reports into."),
      Flag.optional,
    ),
    abortOnConflict: Flag.Boolean("abort-on-conflict").pipe(
      Flag.withDescription("Abort the in-progress git merge after capturing conflict reports."),
      Flag.withDefault(false),
    ),
  },
  (options) => syncUpstream(options),
).pipe(Command.withDescription("Sync Hippo Code with stable upstream T3 Code releases."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
