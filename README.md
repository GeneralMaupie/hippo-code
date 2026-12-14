<p align="center">
  <a href="https://github.com/GeneralMaupie/hippo-code">
    <img src="./hippo/brand/assets/hippo-mark.svg" width="80" height="80" alt="Hippo Code logo" />
  </a>
</p>

<h1 align="center">Hippo Code</h1>

<p align="center">Self-hosted Docker control plane and autonomous Software Factory for coding agents.</p>

<p align="center">
  <a href="./hippo/INSTALL_GUIDE.md"><strong>Beginner Install Guide</strong></a> ·
  <a href="#install">Quick Install</a> ·
  <a href="#software-factory">Software Factory</a> ·
  <a href="#upstream-auto-sync">Upstream Auto-Sync</a> ·
  <a href="#telemetry--privacy">Telemetry & Privacy</a> ·
  <a href="./hippo/PATCH_MAP.md">Patch Map</a> ·
  <a href="./docs/README.md">Core Docs</a>
</p>

> **Attribution & Trademark Notice ([`TRADEMARK.md`](./TRADEMARK.md))**
> **Hippo Code** is an **unofficial fork** based on the MIT-licensed [T3 Code](https://github.com/pingdotgg/t3code) source code (`v0.1.16` pinned in [`.hippo-upstream-version`](./.hippo-upstream-version)). It is **not** affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Hippo Code turns spare hardware (such as an old Linux laptop or home server) into an always-on Docker control plane for Claude Code, Codex CLI, OpenCode, and ACP coding agents, paired with autonomous Software Factory loops inspired by Poteto ([`backnotprop/pstack`](https://github.com/backnotprop/pstack)) and GrokBot.

## What Hippo Code adds

- **Self-hosted Docker stack (`docker/docker-compose.yml`):** Runs `hippo-core` with a tightly scoped `docker-socket-proxy` (internal network, exec/auth/secrets disabled), optional Cloudflare Tunnel (`--profile tunnel`), and optional image auto-updater (`--profile auto-update`).
- **Preloaded agent toolchains + `pstack` skills:** Bundles `@openai/codex`, `opencode-ai`, first-boot Claude Code setup (`install-claude-code`), and automated `pstack` skill synchronization (`sync-pstack-skills`).
- **One-line server & host installers (`install/`):** Hardware-aware setup for old laptops/servers (`install/server.sh`) and connected client/worker machines (`install/host.sh` and `install/host.ps1` served directly by your controller at `/install/host.sh` and `/install/host.ps1`).
- **Autonomous Software Factory (`/factory`):** Bots can own isolated Docker/SSH worker VMs (`hippo-worker`), trigger child workflows autonomously via bot-scoped MCP tools, attach Playwright/live verification evidence to PRs, and pause at fail-closed human Reviewer Guard approvals.
- **Automated upstream release syncing:** Scheduled workflow checks `pingdotgg/t3code` stable tags (`^v\d+\.\d+\.\d+$`), merges clean updates automatically, or opens conflict PRs guided by [`hippo/PATCH_MAP.md`](./hippo/PATCH_MAP.md).

## Install

> **New to Docker or self-hosting?** Follow the step-by-step **[Beginner Install Guide](./hippo/INSTALL_GUIDE.md)**.

### Server / Old Laptop (`install/server.sh`)

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | bash
```

If deploying from a private repository or building locally from source:

```bash
git clone https://github.com/GeneralMaupie/hippo-code.git
cd hippo-code
bash install/server.sh --from-source --keep-awake --create-swap
```

Common server flags:

- `--keep-awake`: Configure `systemd-logind` to ignore laptop lid close and idle suspend.
- `--create-swap`: Create a 4 GB `/swapfile.hippo` on Linux hosts with <=8 GB RAM and low swap.
- `--public-url <url>`: Public HTTP/HTTPS origin used for WebSocket checks, pairing links, and host installer scripts.
- `--tunnel-token <token>`: Enable the `cloudflared` Cloudflare Tunnel Compose profile automatically.
- `--profile auto-update`: Enable periodic container image updates via `docker/scripts/hippo-update.sh`.
- `--dry-run --yes`: Inspect detected CPU/RAM auto-sizing (`HIPPO_MAX_BUILDERS`, `HIPPO_BOT_VM_MEMORY_MB`, `HIPPO_BOT_VM_IDLE_STOP_MIN`) without changing the host.

Manage the running server with `hippo-server` (`status`, `logs`, `pair`, `update`, `backup`, `restore`, `uninstall`).

### Client Workstation & Worker Host (`install/host.sh`, `install/host.ps1`)

Your running controller serves ready-to-run installer scripts pre-templated with your server's `PUBLIC_URL` (also copyable from `/factory` → **Connect a Host**):

```bash
# Linux / macOS
curl -fsSL https://your-hippo-server.example.com/install/host.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://your-hippo-server.example.com/install/host.ps1 | iex
```

Multi-arch container images are published via [`.github/workflows/hippo-docker-release.yml`](./.github/workflows/hippo-docker-release.yml) for `linux/amd64` and `linux/arm64`:

- `ghcr.io/generalmaupie/hippo-code`
- `ghcr.io/generalmaupie/hippo-worker`

## Software Factory

Open **`/factory`** in the sidebar (or run `hippo bot` / `hippo factory` from the CLI) to manage bots, worker VMs, blueprints, live runs, and pending approvals.

- **Shared contracts (`packages/hippo-factory`):** Effect schemas for `BotSpec`, `BotVmRecord`, `GuardDecision`, `PendingApproval`, `VerificationArtifact`, `FactoryRunSummary`, `FactoryBlueprintSummary`, and `HostConnectInfo`.
- **Starter bots (`hippo/bots/*.yaml`):**
  - `benny-triage.yaml` — Read-only webhook/issue intake, deduplication, and reproduction
  - `outer-loop-architect.yaml` — Context distillation, specs, and validation contracts
  - `inner-loop-builder.yaml` — Isolated git worktree implementation and retry loop
  - `live-verifier.yaml` — Ephemeral end-to-end verification and screenshot/log evidence capture
  - `adversarial-reviewer.yaml` — Distinct-model adversarial code review and CI babysitting
  - `factory-improver.yaml` — Weekly telemetry audit and mechanical guardrail PR proposals
- **Workflow blueprints (`hippo/blueprints/*.ts`):**
  - `01-benny-triage.ts`
  - `02-outer-loop-spec.ts`
  - `03-inner-loop-build.ts`
  - `04-live-verify.ts`
  - `05-adversarial-review-babysit.ts`
  - `06-factory-self-improve.ts`
- **Hardened bot sandboxes (`apps/server/src/hippo/vm/`):** Containers drop all Linux capabilities (`CapDrop: ALL`), enable `no-new-privileges`, enforce memory/PID limits, isolate networking to `hippo-sandboxes`, and reap idle sandboxes automatically.
- **Reviewer Guard (`apps/server/src/hippo/guard/`):** Enforces `deny > ask > allow` fail-closed policies before bots merge PRs, push protected branches, or edit hosts.

## Upstream Auto-Sync

- **Pinned release:** [`.hippo-upstream-version`](./.hippo-upstream-version) records the latest merged stable upstream tag (`v0.1.16`).
- **Patch map:** [`hippo/PATCH_MAP.md`](./hippo/PATCH_MAP.md) documents every touched upstream file and how to resolve conflicts without losing Hippo branding, Software Factory hooks, or telemetry protections.
- **Sync CLI (`scripts/hippo/sync-upstream.ts`):**
  ```bash
  # Check for a newer stable pingdotgg/t3code tag (ignores -nightly.* and -preview.*)
  node scripts/hippo/sync-upstream.ts --dry-run

  # Merge a specific or latest stable tag into branch sync/t3code-<tag>
  node scripts/hippo/sync-upstream.ts --tag v0.1.17
  ```
- **Scheduled automation ([`.github/workflows/hippo-upstream-sync.yml`](./.github/workflows/hippo-upstream-sync.yml)):** Checks upstream every 6 hours, merges cleanly via `--merge` PRs (never squashed), or opens an `upstream-sync-conflict` issue/PR when manual resolution is needed.

## Branding & Theme Seam

All brand configuration, generated SVG/PNG/ICO assets, CSS design tokens, and the web build rebrand plugin live outside upstream copy files:

- [`hippo/brand/config.ts`](./hippo/brand/config.ts) and [`hippo/brand/assets/`](./hippo/brand/assets/)
- [`apps/web/src/hippo/brand/HippoWordmark.tsx`](./apps/web/src/hippo/brand/HippoWordmark.tsx) and [`apps/web/src/hippo/theme/hippo-tokens.css`](./apps/web/src/hippo/theme/hippo-tokens.css)
- [`apps/web/vite/hippoRebrand.ts`](./apps/web/vite/hippoRebrand.ts)
- [`scripts/hippo/apply-brand-assets.ts`](./scripts/hippo/apply-brand-assets.ts) and [`scripts/hippo/verify-branding.ts`](./scripts/hippo/verify-branding.ts)

## Telemetry & Privacy

[`apps/server/src/telemetry/AnalyticsService.ts`](./apps/server/src/telemetry/AnalyticsService.ts) disables telemetry by default (`enabledByDefault = false`), removes upstream default ingest keys, and refuses sending events to `ingest.t3.codes` or `*.t3.codes`. Telemetry is only emitted if a custom, non-`t3.codes` `T3CODE_TELEMETRY_HOST` is explicitly configured **and** `HIPPO_TELEMETRY_ENABLED=true` (or `T3CODE_TELEMETRY_ENABLED=true`) is set.

## Development

```bash
vp install
vp run check
vp run --filter t3 build
node scripts/hippo/apply-brand-assets.ts
node scripts/hippo/verify-branding.ts
```

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).
Hippo Code branding assets are original to this fork; upstream T3 Code trademarks remain the property of T3 Tools, Inc. per [`TRADEMARK.md`](./TRADEMARK.md).
