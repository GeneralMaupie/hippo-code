# Hippo Code Upstream Patch Map

Hippo Code is an unofficial fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
To keep automated upstream merges (`scripts/hippo/sync-upstream.ts`) clean and predictable, all Hippo-specific additions stay isolated in `hippo/`, `packages/hippo-factory/`, `apps/*/src/hippo/`, `apps/web/vite/hippoRebrand.ts`, `install/`, `docker/`, and `scripts/hippo/`, connected to upstream code through the 35 upstream files documented below.

---

## Touched Upstream Files

### Documentation & Workspace Config

| File                                                      | Hook / Modification Purpose                                                                                                                                             | Typical Upstream Conflict Risk                             |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [`README.md`](../README.md)                               | Replaces upstream README with Hippo Code docs, unofficial-fork attribution (`TRADEMARK.md`), server/host installers, Software Factory guide, and `#telemetry--privacy`. | High (accept ours or manually port relevant release notes) |
| [`CONTRIBUTING.md`](../CONTRIBUTING.md)                   | Replaces upstream contributing policy with Hippo Code modular seam guidelines and verification workflow.                                                                | Low (always keep ours)                                     |
| [`apps/server/package.json`](../apps/server/package.json) | Adds `"@hippo/factory": "workspace:*"` dependency.                                                                                                                      | Low (lockfile & adjacent dependencies)                     |
| [`apps/web/package.json`](../apps/web/package.json)       | Adds `"@hippo/factory": "workspace:*"` dependency.                                                                                                                      | Low (lockfile & adjacent dependencies)                     |
| [`pnpm-lock.yaml`](../pnpm-lock.yaml)                     | Workspace lockfile updated by `vp install` to link `@hippo/factory` (`workspace:*`) into `apps/server` and `apps/web`.                                                  | Low (accept theirs, then run `vp install`)                 |

### Web UI, Assets & Build Seam

| File                                                                                                                        | Hook / Modification Purpose                                                                                                                                                                  | Typical Upstream Conflict Risk                    |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [`apps/web/vite.config.ts`](../apps/web/vite.config.ts)                                                                     | Imports `HIPPO_BRAND` and `hippoRebrandPlugin()` (`./vite/hippoRebrand`), sets `bootstrapTitlePlugin` baseName to `HIPPO_BRAND.appName`, and applies `hippoRebrandPlugin()` after `react()`. | Low                                               |
| [`apps/web/index.html`](../apps/web/index.html)                                                                             | Replaces `<title>T3 Code</title>`, splash `aria-label`, and logo `alt` with `"Hippo Code"`.                                                                                                  | Low (boot theme script is untouched)              |
| [`apps/web/public/manifest.webmanifest`](../apps/web/public/manifest.webmanifest)                                           | Changes PWA `name` and `short_name` from `"T3 Code"` to `"Hippo Code"`.                                                                                                                      | Low                                               |
| [`apps/web/src/branding.ts`](../apps/web/src/branding.ts)                                                                   | Imports `HIPPO_BRAND` from `hippo/brand/config.ts`; defaults `APP_BASE_NAME` to `"Hippo Code"` and points download/mobile URLs to `GeneralMaupie/hippo-code`.                                | Low                                               |
| [`apps/web/src/index.css`](../apps/web/src/index.css)                                                                       | Single trailing `@import "./hippo/theme/hippo-tokens.css";` seam exposing `@layer hippo-theme` tokens.                                                                                       | Low (always at EOF)                               |
| [`apps/web/src/routeTree.gen.ts`](../apps/web/src/routeTree.gen.ts)                                                         | Generated TanStack Router tree adding the `/factory` route (`apps/web/src/routes/_chat.factory.tsx`).                                                                                        | Low (regenerate via Vite build/dev if conflicted) |
| [`apps/web/src/components/sidebar/mainAppLocation.ts`](../apps/web/src/components/sidebar/mainAppLocation.ts)               | Adds `factory` (`/factory`) to `isSidebarUtilityPage()` so leaving `/factory` preserves return history.                                                                                      | Low                                               |
| [`apps/web/src/components/sidebar/SidebarChrome.tsx`](../apps/web/src/components/sidebar/SidebarChrome.tsx)                 | Replaces `T3Wordmark` with `HippoWordmark`, updates home `aria-label` to `Hippo Code home`, and adds the `Factory` sidebar item (`/factory`).                                                | Medium                                            |
| [`apps/web/src/components/T3Wordmark.tsx`](../apps/web/src/components/T3Wordmark.tsx)                                       | Re-exports/renders `HippoWordmark` from `../hippo/brand/HippoWordmark`.                                                                                                                      | Low                                               |
| [`apps/web/src/components/T3AppIcon.tsx`](../apps/web/src/components/T3AppIcon.tsx)                                         | Points app icon import to `hippo/brand/assets/apple-touch-icon.png`.                                                                                                                         | Low                                               |
| [`apps/web/src/components/InstallT3Commands.tsx`](../apps/web/src/components/InstallT3Commands.tsx)                         | Serves `/install/host.sh` and `/install/host.ps1` from current origin (with `GeneralMaupie/hippo-code` raw GitHub fallback) and updates `t3` copy to `hippo`.                                | Low                                               |
| [`apps/web/src/components/GitHubStarPrompt.tsx`](../apps/web/src/components/GitHubStarPrompt.tsx)                           | Points `REPOSITORY` to `HIPPO_BRAND.repoSlug` and toast copy to `"Hippo Code"`.                                                                                                              | Low                                               |
| [`apps/web/src/legalLinks.ts`](../apps/web/src/legalLinks.ts)                                                               | Points `PRIVACY_POLICY_URL` to `${HIPPO_BRAND.repoUrl}#telemetry--privacy`.                                                                                                                  | Low                                               |
| [`apps/web/src/lib/bootError.ts`](../apps/web/src/lib/bootError.ts)                                                         | Sets `FALLBACK_TRIAGE_COMMAND = "hippo triage"`, `DOWNLOAD_URL`/`ISSUE_URL` to `GeneralMaupie/hippo-code`, and boot-error strings to `"Hippo Code"`.                                         | Low                                               |
| [`apps/web/src/connection/clientMetadata.ts`](../apps/web/src/connection/clientMetadata.ts)                                 | Sets client labels to `"Hippo Code Desktop"` and `"Hippo Code Web"`.                                                                                                                         | Low                                               |
| [`apps/web/src/components/desktopUpdate.logic.ts`](../apps/web/src/components/desktopUpdate.logic.ts)                       | Defaults `DEFAULT_DESKTOP_RELEASE_REPOSITORY` to `HIPPO_BRAND.repoSlug`.                                                                                                                     | Low                                               |
| [`apps/web/src/components/onboarding/WelcomePage.tsx`](../apps/web/src/components/onboarding/WelcomePage.tsx)               | Updates `TelemetryNotice` copy to explain Hippo Code's default-off telemetry policy.                                                                                                         | Low-Medium                                        |
| [`apps/web/src/components/settings/MultipleAccountsNote.tsx`](../apps/web/src/components/settings/MultipleAccountsNote.tsx) | Points `MULTIPLE_ACCOUNTS_FAQ_URL` to `${HIPPO_BRAND.repoUrl}/blob/main/docs/user/faq.md`.                                                                                                   | Low                                               |
| [`apps/web/src/components/settings/ThemePreviewCircles.tsx`](../apps/web/src/components/settings/ThemePreviewCircles.tsx)   | Sets standard theme card label to `HIPPO_BRAND.appName`.                                                                                                                                     | Low                                               |
| [`apps/web/src/components/workflows/WorkflowInbox.tsx`](../apps/web/src/components/workflows/WorkflowInbox.tsx)             | Points `WORKFLOWS_GUIDE_URL` to `${HIPPO_BRAND.repoUrl}/blob/main/docs/user/workflows.md`.                                                                                                   | Low                                               |

### Server, Telemetry, MCP & CLI

| File                                                                                                      | Hook / Modification Purpose                                                                                                                                                                                                  | Typical Upstream Conflict Risk |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| [`apps/server/src/telemetry/AnalyticsService.ts`](../apps/server/src/telemetry/AnalyticsService.ts)       | Fork telemetry guard: sets `enabledByDefault = false`, removes T3's default ingest key/host, and blocks `ingest.t3.codes` / `*.t3.codes` even when enabled.                                                                  | Medium                         |
| [`apps/server/src/server.ts`](../apps/server/src/server.ts)                                               | Wires `readPublicWebhookBaseUrl()` fallback in `layerScheduledTaskWebhookOrigin`, mounts `HippoHttp.layer` in `layerMakeRoutes`, and provides `layerHippoServices` in `layerServerApplication` after `layerRuntimeServices`. | Medium                         |
| [`apps/server/src/mcp/McpHttpServer.ts`](../apps/server/src/mcp/McpHttpServer.ts)                         | Registers `layerHippoBotToolkit` (`HippoBotToolkit` + `HippoBotHandlers.layer`) outside `layerTools` and merges it into `McpHttpServer.layer` to keep `AgentContextBudget` unchanged.                                        | Medium                         |
| [`apps/server/src/binCli.ts`](../apps/server/src/binCli.ts)                                               | Renames root CLI command from `t3` to `hippo`, updates root/Remote Connect descriptions, and mounts `hippoCommand`, `botCommand`, `factoryCommand`, and `pairingLinkCommand`.                                                | Low-Medium                     |
| [`apps/server/src/cli/server.ts`](../apps/server/src/cli/server.ts)                                       | Updates server start/serve descriptions and CLI error hints to `Hippo Code` / `hippo`.                                                                                                                                       | Low                            |
| [`apps/server/src/cli/config.ts`](../apps/server/src/cli/config.ts)                                       | Updates `baseDirFlag` description and running-server error message to `"Hippo Code"`.                                                                                                                                        | Low                            |
| [`apps/server/src/cli/pair.ts`](../apps/server/src/cli/pair.ts)                                           | Updates pairing command description and error text to `"Hippo Code"` / `"Remote Connect"`.                                                                                                                                   | Low                            |
| [`apps/server/src/cli/install.ts`](../apps/server/src/cli/install.ts)                                     | Points fallback install snippet in `installCli` to `GeneralMaupie/hippo-code` host installer (keeps `.cmd` test marker compatible).                                                                                          | Low                            |
| [`apps/server/src/project/ManagedProjectFolders.ts`](../apps/server/src/project/ManagedProjectFolders.ts) | Updates generated project README footer link to `Hippo Code`.                                                                                                                                                                | Low                            |
| [`apps/server/src/triage/TriageService.ts`](../apps/server/src/triage/TriageService.ts)                   | Sets `T3CODE_REPOSITORY_URL` to `https://github.com/GeneralMaupie/hippo-code`.                                                                                                                                               | Low                            |

---

## General Conflict-Resolution Workflow

When `node scripts/hippo/sync-upstream.ts` (or `.github/workflows/hippo-upstream-sync.yml`) reports a conflict on branch `sync/t3code-<tag>`:

1. **Checkout the sync branch and start or resume the merge:**
   ```bash
   git fetch upstream --tags
   git checkout -B sync/t3code-<tag>
   git merge --no-edit <tag>
   ```
2. **Resolve each conflicted file carefully:**
   - **Never** discard Hippo's branding, telemetry guard (`AnalyticsService.ts`), `@hippo/factory` dependency/wiring, or `/factory` integration when taking upstream changes.
   - Keep `hippoRebrandPlugin()` in `apps/web/vite.config.ts` immediately after `react({ compiler: true })` so any new upstream `"T3 Code"` strings and translations automatically rebrand at build time.
   - Note: Environment compatibility identifiers (`T3CODE_*` env vars, `/.well-known/t3/environment`, and `T3` workflow runtime global) are intentionally preserved so upstream scripts/CLI flags/workflows merge cleanly.
3. **Update `.hippo-upstream-version`:**
   ```bash
   printf '%s\n' '<tag>' > .hippo-upstream-version
   ```
4. **Refresh workspace lockfile if upstream modified any `package.json`:**
   ```bash
   vp install
   ```
5. **Run full verification before committing and pushing:**
   ```bash
   vp run check
   vp test run packages/hippo-factory apps/server/src/hippo apps/server/src/telemetry/AnalyticsService.test.ts apps/server/src/provider/AgentContextBudget.test.ts apps/web/src/components/GitHubStarPrompt.test.ts apps/server/src/cli/install.test.ts
   vp run --filter t3 build
   node scripts/hippo/apply-brand-assets.ts
   node scripts/hippo/verify-branding.ts
   ```

---

## Critical Seam Invariants

- **`apps/server/src/telemetry/AnalyticsService.ts`:** Keep `enabledByDefault = false`, empty default key, `isAllowedTelemetryHost` blocking `t3.codes` / `*.t3.codes`, and both `HIPPO_TELEMETRY_ENABLED` and `T3CODE_TELEMETRY_ENABLED` guards; verify `AnalyticsService.test.ts` passes.
- **`apps/server/src/mcp/McpHttpServer.ts`:** Keep `layerHippoBotToolkit` outside `layerTools`; verify `AgentContextBudget.test.ts` passes with unmodified `agentContextBudget.json`.
- **`apps/server/src/server.ts`:** Keep `layerHippoServices` in `layerServerApplication` right after `layerRuntimeServices`, `HippoHttp.layer` in `layerMakeRoutes` before `ServerHttp.layerStaticAndDevRoute`, and `readPublicWebhookBaseUrl()` in `layerScheduledTaskWebhookOrigin`.
- **`apps/web/src/routeTree.gen.ts`:** Keep `/factory` (`_chat.factory.tsx`); if conflicted, regenerate cleanly via `vp run --filter t3 build`.
- **`apps/web/src/components/sidebar/SidebarChrome.tsx`:** Keep zero em-dashes (`t3code/no-em-dash-copy`) and preserve `HippoWordmark` + `/factory` nav entry.
