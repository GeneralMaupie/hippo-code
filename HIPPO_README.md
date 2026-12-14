# Hippo Code

**Hippo Code** is an unofficial, self-hostable fork of T3 Code focused on running an always-on headless software factory on spare hardware (such as an old Linux laptop or home server) with isolated worker sandboxes, human-in-the-loop guardrails, and automated upstream release tracking.

> **Attribution & Trademark Notice ([`TRADEMARK.md`](./TRADEMARK.md))**
> Hippo Code is an unofficial fork based on the MIT-licensed T3 Code source code. It is **not** affiliated with, endorsed by, or maintained by T3 Tools, Inc.

---

## Key Additions

### 1. Old-Laptop Server & Host Installers

- **Docker Compose stack (`docker/docker-compose.yml`):** Runs `hippo-core` alongside a scoped `docker-socket-proxy`, optional `cloudflared` tunnel profile (`--profile tunnel`), and optional `hippo-updater` auto-update profile (`--profile auto-update`).
- **Host & server installers (`install/`):**
  - `install/server.sh` — Provisions an always-on headless server on an old Linux laptop or host (Docker / Compose stack, persistent data, pairing link, optional Cloudflare tunnel).
  - `install/host.sh` / `install/host.ps1` — Connects Linux/macOS or Windows workstations and worker nodes to the Hippo server.
- **Prebuilt multi-arch images:** Published via `.github/workflows/hippo-docker-release.yml` to:
  - `ghcr.io/generalmaupie/hippo-code` (`linux/amd64`, `linux/arm64`)
  - `ghcr.io/generalmaupie/hippo-worker` (`linux/amd64`, `linux/arm64`)

### 2. Software Factory Blueprints & Bots

- **Contracts (`packages/hippo-factory`):** Effect schemas for `BotSpec`, `BotVmConfig`, `BotGuardRule`, `TrustLevel` (`observe`, `draft_verify`, `ready_babysit`, `auto_merge`), `PendingApproval`, `VerificationArtifact`, and `FactoryRunSummary`.
- **Bot definitions (`hippo/bots/*.yaml`):**
  - `benny-triage.yaml` — Read-only intake & reproduction
  - `outer-loop-architect.yaml` — Context distillation, specs, & validation contracts
  - `inner-loop-builder.yaml` — Isolated git worktree implementation
  - `live-verifier.yaml` — Ephemeral end-to-end verification & evidence capture
  - `adversarial-reviewer.yaml` — Cross-model review & CI babysitting
  - `factory-improver.yaml` — Weekly failure audit & mechanical guardrail proposals
- **Workflow blueprints (`hippo/blueprints/`):**
  - `01-benny-triage.ts`
  - `02-outer-loop-spec.ts`
  - `03-inner-loop-build.ts`
  - `04-live-verify.ts`
  - `05-adversarial-review-babysit.ts`
  - `06-factory-self-improve.ts`

### 3. Upstream Sync Automation

- **Version pin:** `.hippo-upstream-version` tracks the latest merged stable upstream tag (`v0.1.16`).
- **Patch map:** [`hippo/PATCH_MAP.md`](./hippo/PATCH_MAP.md) documents every upstream file modified in this fork and how to resolve conflicts cleanly.
- **Sync CLI (`scripts/hippo/sync-upstream.ts`):**
  ```bash
  # Check for a newer stable pingdotgg/t3code tag (ignores -nightly.* and -preview.*)
  node scripts/hippo/sync-upstream.ts --dry-run

  # Merge a specific or latest stable tag into branch sync/t3code-<tag>
  node scripts/hippo/sync-upstream.ts --tag v0.1.17
  ```
- **Scheduled GitHub Action (`.github/workflows/hippo-upstream-sync.yml`):** Runs every 6 hours (`17 */6 * * *`), merges cleanly via `--merge` auto-merge PRs labeled `upstream-sync` (never squashed), or opens/updates an `upstream-sync-conflict` issue and optional webhook alert if conflicts occur.

### 4. Branding & Telemetry Safety

- **Independent branding (`hippo/brand/config.ts`, `hippo/brand/assets/`):** Original geometric Hippo Code SVG, PNGs, ICO, manifest, and CSS layer seam (`apps/web/src/hippo/theme/hippo-tokens.css`).
- **Build-time brand application & verification:**
  ```bash
  vp run --filter t3 build
  node scripts/hippo/apply-brand-assets.ts
  node scripts/hippo/verify-branding.ts
  ```
- **Default-off telemetry (`apps/server/src/telemetry/AnalyticsService.ts`):** Analytics are disabled by default (`enabledByDefault = false`) and refuse sending to `ingest.t3.codes` / `*.t3.codes`. Telemetry is only emitted if a non-T3 `T3CODE_TELEMETRY_HOST` is explicitly configured **and** `HIPPO_TELEMETRY_ENABLED=true` (or `T3CODE_TELEMETRY_ENABLED=true`) is set.
