#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${HOME:-/data}"
T3_HOME_DIR="${T3CODE_HOME:-${DATA_DIR}/.t3}"
SERVER_PORT="${T3CODE_PORT:-3773}"

mkdir -p \
  "${DATA_DIR}/.local/bin" \
  "${T3_HOME_DIR}/userdata/logs" \
  "${DATA_DIR}/backups" \
  "${DATA_DIR}/workspaces" 2>/dev/null || true

if [ ! -w "${DATA_DIR}" ]; then
  echo "[entrypoint] ERROR: ${DATA_DIR} is not writable by $(id -un) (uid=$(id -u))." >&2
  echo "[entrypoint] Fix host bind-mount ownership with: chown -R $(id -u):$(id -g) <data-dir>" >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  set -- hippo serve
fi

is_server_command=0
case "${1:-}" in
  hippo|t3)
    case "${2:-}" in
      serve|start|"")
        is_server_command=1
        ;;
    esac
    ;;
  -*)
    is_server_command=1
    ;;
esac

if [ "${is_server_command}" -eq 1 ]; then
  # Sync pstack skills into Claude, Codex, and OpenCode directories without clobbering user folders.
  if command -v sync-pstack-skills >/dev/null 2>&1; then
    sync-pstack-skills || true
  fi

  # Install Claude Code on first boot asynchronously so container startup/healthcheck is never blocked.
  case "${HIPPO_INSTALL_CLAUDE_CODE:-true}" in
    false|FALSE|0|no|NO)
      ;;
    *)
      if command -v install-claude-code >/dev/null 2>&1 && ! command -v claude >/dev/null 2>&1; then
        ( install-claude-code >> "${T3_HOME_DIR}/userdata/logs/install-claude-code.log" 2>&1 ) &
      fi
      ;;
  esac

  # Headless Bot VM worker bootstrap & pairing support.
  if [ -n "${HIPPO_WORKER_BOOTSTRAP_SECRET:-}" ]; then
    mkdir -p "${T3_HOME_DIR}/userdata"
    bootstrap_meta="${T3_HOME_DIR}/worker-bootstrap.json"
    node -e '
      const fs = require("node:fs");
      const meta = {
        workerMode: true,
        workerName: process.env.HIPPO_WORKER_NAME || require("node:os").hostname(),
        botId: process.env.HIPPO_BOT_ID || null,
        vmId: process.env.HIPPO_VM_ID || null,
        controlPlaneUrl: process.env.HIPPO_CONTROL_PLANE_URL || null,
        bootstrapConfigured: true,
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(process.argv[1], JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
    ' "${bootstrap_meta}" 2>/dev/null || true

    # Optional non-blocking automated pairing when a control plane callback or pairing code is supplied.
    if [ -n "${HIPPO_CONTROL_PLANE_URL:-}" ] && [ "${HIPPO_WORKER_AUTO_PAIR:-true}" != "false" ]; then
      (
        attempts=0
        while [ "${attempts}" -lt 60 ]; do
          if curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health" >/dev/null 2>&1 \
            || curl -fsS "http://127.0.0.1:${SERVER_PORT}/.well-known/t3/environment" >/dev/null 2>&1; then
            break
          fi
          attempts=$((attempts + 1))
          sleep 1
        done

        if [ -n "${HIPPO_CONTROL_PLANE_PAIRING_CODE:-}" ]; then
          hippo environment link "${HIPPO_CONTROL_PLANE_URL}" \
            --pairing-code "${HIPPO_CONTROL_PLANE_PAIRING_CODE}" \
            --access auto >/dev/null 2>&1 || true
        fi

        if [ -n "${HIPPO_WORKER_CALLBACK_URL:-}" ]; then
          pairing_json="$(hippo auth pairing create --base-dir "${T3_HOME_DIR}" --label "hippo-control-plane" --ttl 24h --json 2>/dev/null || true)"
          if [ -n "${pairing_json}" ]; then
            payload="$(node -e '
              const p = JSON.parse(process.argv[1]);
              console.log(JSON.stringify({
                workerName: process.env.HIPPO_WORKER_NAME || require("node:os").hostname(),
                botId: process.env.HIPPO_BOT_ID || undefined,
                vmId: process.env.HIPPO_VM_ID || undefined,
                bootstrapSecret: process.env.HIPPO_WORKER_BOOTSTRAP_SECRET,
                pairingToken: p.credential,
                endpointUrl: process.env.HIPPO_WORKER_PUBLIC_URL || undefined,
              }));
            ' "${pairing_json}" 2>/dev/null || true)"
            if [ -n "${payload}" ]; then
              curl -fsS -X POST "${HIPPO_WORKER_CALLBACK_URL}" \
                -H "Content-Type: application/json" \
                -H "Authorization: Bearer ${HIPPO_WORKER_BOOTSTRAP_SECRET}" \
                -d "${payload}" >/dev/null 2>&1 || true
            fi
          fi
        fi
      ) >> "${T3_HOME_DIR}/userdata/logs/worker-bootstrap.log" 2>&1 &
    fi
  fi
fi

exec "$@"
