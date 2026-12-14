# Contributing to Hippo Code

**Hippo Code** is an unofficial, MIT-licensed fork of [T3 Code](https://github.com/pingdotgg/t3code) focused on self-hosted Docker deployments, old-laptop/host installers, and the autonomous Software Factory (`/factory`).

## Architecture & Upstream Sync Discipline

Because Hippo Code continuously tracks stable upstream releases from `pingdotgg/t3code` via [`scripts/hippo/sync-upstream.ts`](./scripts/hippo/sync-upstream.ts), please keep changes modular:

1. **Put new code in Hippo namespaces:** Place new modules under `hippo/`, `packages/hippo-factory/`, `apps/*/src/hippo/`, `install/`, `docker/`, or `scripts/hippo/`.
2. **Keep upstream hooks minimal:** Only modify upstream files when adding a thin seam or branding hook, and document every touched upstream file plus conflict-resolution instructions in [`hippo/PATCH_MAP.md`](./hippo/PATCH_MAP.md).
3. **Never compromise fork safety guards:**
   - Telemetry in [`apps/server/src/telemetry/AnalyticsService.ts`](./apps/server/src/telemetry/AnalyticsService.ts) must remain disabled by default and block `*.t3.codes`.
   - Maintain clear unofficial-fork attribution per [`TRADEMARK.md`](./TRADEMARK.md) and never ship T3 Code logos or `t3.codes` endpoints as Hippo defaults.
4. **Preserve bot context isolation:** Bot-only MCP tools stay gated behind `isHippoBotInvocation` in [`HippoBotToolkit.ts`](./apps/server/src/hippo/mcp/HippoBotToolkit.ts) so interactive sessions stay within `AgentContextBudget.test.ts`.

## Verification Checklist

Before committing or opening a pull request:

```bash
vp run check
vp test run packages/hippo-factory apps/server/src/hippo apps/server/src/telemetry/AnalyticsService.test.ts apps/server/src/provider/AgentContextBudget.test.ts
vp run --filter t3 build
node scripts/hippo/apply-brand-assets.ts
node scripts/hippo/verify-branding.ts
```

For installer or Docker changes, also validate:

```bash
bash -n install/*.sh docker/docker-entrypoint.sh docker/scripts/*.sh docker/bin/*
docker compose -f docker/docker-compose.yml config >/dev/null
```
