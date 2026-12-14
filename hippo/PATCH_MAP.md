# Hippo Code Upstream Patch Map

Hippo Code is an unofficial fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
To keep automated upstream merges (`scripts/hippo/sync-upstream.ts`) clean and predictable, all Hippo-specific changes stay isolated in `hippo/`, `packages/hippo-factory/`, `apps/*/src/hippo/`, `install/`, `docker/`, and `scripts/hippo/`, connected to upstream code through minimal hooks in the 13 upstream files documented below.

---

## Touched Upstream Files

| File                                                                                                          | Hook / Modification Purpose                                                                                                                                                                                                                                                                   | Typical Upstream Conflict Risk                          |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| [`apps/web/src/branding.ts`](../apps/web/src/branding.ts)                                                     | Imports `HIPPO_BRAND` from `hippo/brand/config.ts`; defaults `APP_BASE_NAME` to `"Hippo Code"` and updates `DESKTOP_DOWNLOAD_URL` / `MOBILE_APP_URL` to `GeneralMaupie/hippo-code`.                                                                                                           | Low                                                     |
| [`apps/web/index.html`](../apps/web/index.html)                                                               | Replaces `<title>T3 Code</title>`, splash `aria-label`, and logo `alt` with `"Hippo Code"`.                                                                                                                                                                                                   | Low (boot theme script above line 685 is untouched)     |
| [`apps/web/src/index.css`](../apps/web/src/index.css)                                                         | Single trailing `@import "./hippo/theme/hippo-tokens.css";` seam exposing `@layer hippo-theme` tokens.                                                                                                                                                                                        | Low (always at EOF)                                     |
| [`apps/web/src/routeTree.gen.ts`](../apps/web/src/routeTree.gen.ts)                                           | Generated TanStack Router tree adding the `/factory` route (`apps/web/src/routes/_chat.factory.tsx`).                                                                                                                                                                                         | Low (regenerate via Vite build/dev if conflicted)       |
| [`apps/web/src/components/sidebar/mainAppLocation.ts`](../apps/web/src/components/sidebar/mainAppLocation.ts) | Adds `factory` (`/factory`) to `isSidebarUtilityPage()` so opening and leaving the Software Factory workspace preserves modal return paths.                                                                                                                                                   | Low                                                     |
| [`apps/web/src/components/sidebar/SidebarChrome.tsx`](../apps/web/src/components/sidebar/SidebarChrome.tsx)   | Replaces `T3Wordmark` with `HippoWordmark` (`../../hippo/brand/HippoWordmark`), updates home `aria-label` to `Hippo Code home`, and adds a `Factory` sidebar utility item navigating to `/factory`.                                                                                           | Medium (sidebar header & utility icons evolve upstream) |
| [`apps/server/src/telemetry/AnalyticsService.ts`](../apps/server/src/telemetry/AnalyticsService.ts)           | Fork telemetry guard: sets `enabledByDefault = false`, removes T3's default ingest key/host, and refuses sending to `ingest.t3.codes` / `*.t3.codes` unless a non-T3 `T3CODE_TELEMETRY_HOST` and `HIPPO_TELEMETRY_ENABLED=true` or `T3CODE_TELEMETRY_ENABLED=true` are explicitly configured. | Medium (new telemetry config flags or consent logic)    |
| [`apps/server/src/binCli.ts`](../apps/server/src/binCli.ts)                                                   | Mounts Hippo CLI commands (`hippo`, `bot`, `factory`, `pairing-link`) into `makeCli()`.                                                                                                                                                                                                       | Low-Medium                                              |
| [`apps/server/src/server.ts`](../apps/server/src/server.ts)                                                   | Wires `readPublicWebhookBaseUrl()` fallback in `layerScheduledTaskWebhookOrigin`, mounts `HippoHttp.layer` in `layerMakeRoutes` (before static fallback), and provides `layerHippoServices` in `layerServerApplication` after `layerRuntimeServices`.                                         | Medium (new upstream services/routes in `server.ts`)    |
| [`apps/server/src/mcp/McpHttpServer.ts`](../apps/server/src/mcp/McpHttpServer.ts)                             | Registers `layerHippoBotToolkit` (`HippoBotToolkit` + `HippoBotHandlers.layer`) outside `layerTools` and merges it into `McpHttpServer.layer` so standard session `AgentContextBudget` stays untouched.                                                                                       | Medium (new upstream toolkits/event registrations)      |
| [`apps/server/package.json`](../apps/server/package.json)                                                     | Adds `"@hippo/factory": "workspace:*"` dependency.                                                                                                                                                                                                                                            | Low (lockfile & adjacent dependencies)                  |
| [`apps/web/package.json`](../apps/web/package.json)                                                           | Adds `"@hippo/factory": "workspace:*"` dependency.                                                                                                                                                                                                                                            | Low (lockfile & adjacent dependencies)                  |
| [`pnpm-lock.yaml`](../pnpm-lock.yaml)                                                                         | Workspace lockfile updated by `vp install` to link `@hippo/factory` (`workspace:*`) into `apps/server` and `apps/web`.                                                                                                                                                                        | Low (regenerate via `vp install` on upstream merge)     |

---

## General Conflict-Resolution Workflow

When `node scripts/hippo/sync-upstream.ts` (or `.github/workflows/hippo-upstream-sync.yml`) reports a conflict on branch `sync/t3code-<tag>`:

1. **Checkout the sync branch and start or resume the merge:**
   ```bash
   git fetch upstream --tags
   git checkout -B sync/t3code-<tag>
   git merge --no-edit <tag>
   ```
2. **Resolve each conflicted file using the file-specific rules below:**
   Never discard Hippo's branding, telemetry guard, or `@hippo/factory` integration when taking upstream changes.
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
   vp test run packages/hippo-factory apps/server/src/hippo apps/server/src/telemetry/AnalyticsService.test.ts
   vp run --filter t3 build
   node scripts/hippo/apply-brand-assets.ts
   node scripts/hippo/verify-branding.ts
   ```

---

## File-by-File Resolution Rules

### 1. `apps/web/src/branding.ts`

- **Keep:** `import { HIPPO_BRAND } from "../../../hippo/brand/config.ts";`, `APP_BASE_NAME` fallback to `HIPPO_BRAND.appName`, `DESKTOP_DOWNLOAD_URL = `${HIPPO_BRAND.repoUrl}/releases``, and `MOBILE_APP_URL = HIPPO_BRAND.repoUrl`.
- **Take from upstream:** Any new exported helpers, stage-label logic, or Electron bridge checks.
- **Compliance check:** Ensure no default fallback reverts to `"T3 Code"` or `https://t3.codes/*`.

### 2. `apps/web/index.html`

- **Keep:** `<title>Hippo Code</title>`, `aria-label="Hippo Code splash screen"`, and `alt="Hippo Code"`.
- **Take from upstream:** Boot theme script updates, CSP/meta tags, and splash CSS updates.

### 3. `apps/web/src/index.css`

- **Keep:** `@import "./hippo/theme/hippo-tokens.css";` at the very bottom of the file.
- **Take from upstream:** All upstream styling and Tailwind utility changes above it.

### 4. `apps/web/src/components/sidebar/mainAppLocation.ts`

- **Keep:** Hippo route patterns in `isSidebarUtilityPage` / navigation helpers so Software Factory pages integrate cleanly with back/close modal behavior.
- **Take from upstream:** Upstream history index / TanStack Router tracking changes.

### 5. `apps/web/src/components/sidebar/SidebarChrome.tsx`

- **Keep:** Hippo brand mark/label (replacing upstream `T3Wordmark` / `"T3 Code"` aria-label when shown in web UI) and Hippo Factory sidebar navigation item.
- **Take from upstream:** Layout, accessibility attributes, keyboard shortcuts, and upstream sidebar notices.
- **Lint note:** Ensure zero em-dashes (`—`) in `apps/web/src/**` (`t3code/no-em-dash-copy`) and wrap any untranslated brand literal with the required `-- <reason>` suppression if needed.

### 6. `apps/server/src/telemetry/AnalyticsService.ts`

- **Keep (MANDATORY SAFETY GUARD):**
  - `enabledByDefault = false`
  - No hardcoded T3 PostHog key (`T3CODE_TELEMETRY_KEY` defaults to `""`)
  - `isAllowedTelemetryHost` rejects unset, invalid, `t3.codes`, and `*.t3.codes` (including `ingest.t3.codes`)
  - `HIPPO_TELEMETRY_ENABLED` and `T3CODE_TELEMETRY_ENABLED` opt-in support (only active when a non-T3 `T3CODE_TELEMETRY_HOST` is explicitly provided)
  - Guard check inside both `telemetryEnabled` and `sendBatch`
- **Take from upstream:** Batching, retry/backoff, WSL distro detection, and event property additions.
- **Verify:** `vp test run apps/server/src/telemetry/AnalyticsService.test.ts` must pass.

### 7. `apps/server/src/binCli.ts`

- **Keep:** `hippoCommand`, `botCommand`, `factoryCommand`, and `pairingLinkCommand` mounted onto `makeCli()`.
- **Take from upstream:** Upstream subcommands, runtime layers, and CLI error handling.

### 8. `apps/server/src/server.ts`

- **Keep:**
  - `readPublicWebhookBaseUrl()` fallback inside `layerScheduledTaskWebhookOrigin` (`WEBHOOK_ROUTE_PREFIX` webhook callback base URL).
  - `HippoHttp.layer` mounted inside `layerMakeRoutes` before `ServerHttp.layerStaticAndDevRoute`.
  - `Layer.provide(layerHippoServices)` inside `layerServerApplication.pipe(...)` right after `Layer.provideMerge(layerRuntimeServices)` so `layerRoutes` and `McpHttpServer.layer` share one memoized instance.
- **Take from upstream:** Upstream route additions, middleware, and lifecycle startup wiring.
- **Note:** Preserve upstream's Effect layer memoization order so `ServerSettings`, `ManagedPolicy`, and `SqlitePersistence` are shared.

### 9. `apps/server/src/mcp/McpHttpServer.ts`

- **Keep:** `layerHippoBotToolkit` (`toolkitRegistration(HippoBotToolkit, HippoBotHandlers.layer)`) registered outside `layerTools` and merged into `McpHttpServer.layer`.
- **Take from upstream:** Tool exposure modes, OAuth middleware, and SEP-3415 event plumbing.
- **Verify:** `vp test run apps/server/src/provider/AgentContextBudget.test.ts` must pass with unmodified `agentContextBudget.json`.

### 10. `apps/web/src/routeTree.gen.ts`

- **Keep:** The `/factory` route (`_chat.factory.tsx`) in the generated TanStack Router route tree.
- **Resolution:** Take upstream or delete conflict markers and regenerate cleanly via `vp run --filter t3 build`.

### 11. `apps/server/package.json`, `apps/web/package.json` & `pnpm-lock.yaml`

- **Keep:** `"@hippo/factory": "workspace:*"` in `"dependencies"` for both `apps/server` and `apps/web`.
- **Take from upstream:** All upstream dependency bumps and script changes. After resolving `package.json` conflicts, accept `pnpm-lock.yaml` from upstream and run `vp install` to refresh workspace links.
