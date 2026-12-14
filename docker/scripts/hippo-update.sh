#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_DIR="${HIPPO_COMPOSE_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
COMPOSE_FILE=""
ENV_FILE=""
DAEMON_MODE=0
INTERVAL_SEC="${HIPPO_UPDATE_INTERVAL_SEC:-21600}"
FORCE_UPDATE=0
SKIP_BACKUP=0
HEALTH_TIMEOUT_SEC="${HIPPO_HEALTH_TIMEOUT_SEC:-120}"
SERVICE_NAME="hippo-core"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir|-d)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      COMPOSE_DIR="$2"
      shift 2
      ;;
    --compose-file|-f)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --env-file)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      ENV_FILE="$2"
      shift 2
      ;;
    --daemon)
      DAEMON_MODE=1
      shift
      ;;
    --interval)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      INTERVAL_SEC="$2"
      shift 2
      ;;
    --force)
      FORCE_UPDATE=1
      shift
      ;;
    --skip-backup)
      SKIP_BACKUP=1
      shift
      ;;
    --health-timeout)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      HEALTH_TIMEOUT_SEC="$2"
      shift 2
      ;;
    --help|-h)
      cat <<'EOF'
Usage: hippo-update.sh [options]

Options:
  -d, --dir <path>            Compose deployment directory
  -f, --compose-file <path>   Explicit docker-compose.yml path
  --env-file <path>           Explicit .env file path
  --daemon                    Run continuously on an interval
  --interval <seconds>        Sleep interval in daemon mode (default: 21600)
  --force                     Recreate hippo-core even if image digest is unchanged
  --skip-backup               Skip pre-update SQLite backup
  --health-timeout <seconds>  Healthcheck wait timeout after update (default: 120)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

[ -n "${COMPOSE_FILE}" ] || COMPOSE_FILE="${COMPOSE_DIR}/docker-compose.yml"
[ -n "${ENV_FILE}" ] || ENV_FILE="${COMPOSE_DIR}/.env"

load_env_file() {
  if [ -f "${ENV_FILE}" ]; then
    set -a
    # shellcheck disable=SC1090
    source "${ENV_FILE}"
    set +a
  fi
}

resolve_compose_project() {
  if [ -n "${COMPOSE_PROJECT_NAME:-}" ]; then
    return 0
  fi
  local detected
  detected="$(docker ps --filter "label=com.docker.compose.service=${SERVICE_NAME}" \
    --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null | head -n 1 || true)"
  if [ -n "${detected}" ]; then
    export COMPOSE_PROJECT_NAME="${detected}"
  fi
}

compose_cmd() {
  local args=(-f "${COMPOSE_FILE}")
  if [ -f "${ENV_FILE}" ]; then
    args+=(--env-file "${ENV_FILE}")
  fi
  docker compose "${args[@]}" "$@"
}

wait_for_healthy() {
  local cid="$1"
  local timeout="$2"
  local elapsed=0

  while [ "${elapsed}" -lt "${timeout}" ]; do
    local state
    state="$(docker inspect --format='{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${cid}" 2>/dev/null || echo "missing")"
    case "${state}" in
      healthy)
        return 0
        ;;
      unhealthy|exited|dead)
        return 1
        ;;
    esac
    sleep 2
    elapsed=$((elapsed + 2))
  done
  return 1
}

perform_update() {
  local lock_dir="/tmp/hippo-update.lock"
  if ! mkdir "${lock_dir}" 2>/dev/null; then
    echo "[hippo-update] Another update is already in progress; skipping."
    return 0
  fi
  trap 'rmdir "${lock_dir}" 2>/dev/null || true' RETURN

  load_env_file
  resolve_compose_project

  if [ ! -f "${COMPOSE_FILE}" ]; then
    echo "[hippo-update] Compose file not found: ${COMPOSE_FILE}" >&2
    return 1
  fi

  local target_image="${HIPPO_IMAGE:-ghcr.io/generalmaupie/hippo-code:latest}"
  local worker_image="${HIPPO_WORKER_IMAGE:-ghcr.io/generalmaupie/hippo-worker:latest}"
  local rollback_tag="hippo-code:rollback"

  local current_cid=""
  local prev_image_id=""
  current_cid="$(compose_cmd ps -q "${SERVICE_NAME}" 2>/dev/null | head -n 1 || true)"
  if [ -n "${current_cid}" ]; then
    prev_image_id="$(docker inspect --format='{{.Image}}' "${current_cid}" 2>/dev/null || true)"
  fi
  if [ -z "${prev_image_id}" ]; then
    prev_image_id="$(docker image inspect --format='{{.Id}}' "${target_image}" 2>/dev/null || true)"
  fi

  echo "[hippo-update] Checking ${target_image}..."
  if ! compose_cmd pull "${SERVICE_NAME}"; then
    echo "[hippo-update] Failed to pull ${target_image}" >&2
    return 1
  fi

  # Best-effort worker image refresh so new Bot VMs pick up updates too.
  if [ -n "${worker_image}" ]; then
    docker pull "${worker_image}" >/dev/null 2>&1 || true
  fi

  local new_image_id
  new_image_id="$(docker image inspect --format='{{.Id}}' "${target_image}" 2>/dev/null || true)"
  if [ "${FORCE_UPDATE}" -eq 0 ] && [ -n "${prev_image_id}" ] && [ "${prev_image_id}" = "${new_image_id}" ]; then
    echo "[hippo-update] Already running latest ${target_image} (${new_image_id})."
    return 0
  fi

  if [ -n "${prev_image_id}" ]; then
    docker tag "${prev_image_id}" "${rollback_tag}"
  fi

  if [ "${SKIP_BACKUP}" -eq 0 ] && [ -n "${current_cid}" ]; then
    local running
    running="$(docker inspect --format='{{.State.Running}}' "${current_cid}" 2>/dev/null || echo "false")"
    if [ "${running}" = "true" ]; then
      echo "[hippo-update] Creating pre-update SQLite backup..."
      if ! docker exec "${current_cid}" hippo-backup-db; then
        echo "[hippo-update] Pre-update SQLite backup failed; aborting update." >&2
        docker rmi "${rollback_tag}" >/dev/null 2>&1 || true
        return 1
      fi
    fi
  fi

  echo "[hippo-update] Recreating ${SERVICE_NAME}..."
  if ! compose_cmd up -d --no-build --force-recreate "${SERVICE_NAME}"; then
    echo "[hippo-update] Failed to start updated ${SERVICE_NAME}; rolling back..." >&2
    if docker image inspect "${rollback_tag}" >/dev/null 2>&1; then
      docker tag "${rollback_tag}" "${target_image}"
      compose_cmd up -d --no-build --force-recreate "${SERVICE_NAME}" || true
      docker rmi "${rollback_tag}" >/dev/null 2>&1 || true
    fi
    return 1
  fi

  local new_cid
  new_cid="$(compose_cmd ps -q "${SERVICE_NAME}" 2>/dev/null | head -n 1 || true)"
  if [ -n "${new_cid}" ] && wait_for_healthy "${new_cid}" "${HEALTH_TIMEOUT_SEC}"; then
    echo "[hippo-update] ${SERVICE_NAME} is healthy on ${new_image_id}."
    docker rmi "${rollback_tag}" >/dev/null 2>&1 || true
    docker image prune -f >/dev/null 2>&1 || true
    return 0
  fi

  echo "[hippo-update] Healthcheck failed for updated ${SERVICE_NAME}; rolling back to ${prev_image_id}..." >&2
  if [ -n "${prev_image_id}" ] && docker image inspect "${rollback_tag}" >/dev/null 2>&1; then
    docker tag "${rollback_tag}" "${target_image}"
    compose_cmd up -d --no-build --force-recreate "${SERVICE_NAME}" || true
    local restored_cid
    restored_cid="$(compose_cmd ps -q "${SERVICE_NAME}" 2>/dev/null | head -n 1 || true)"
    if [ -n "${restored_cid}" ] && wait_for_healthy "${restored_cid}" "${HEALTH_TIMEOUT_SEC}"; then
      echo "[hippo-update] Rollback succeeded; ${SERVICE_NAME} is healthy again."
    else
      echo "[hippo-update] Rollback started, check logs and run 'hippo-server restore' if needed." >&2
    fi
    docker rmi "${rollback_tag}" >/dev/null 2>&1 || true
  fi
  return 1
}

if [ "${DAEMON_MODE}" -eq 1 ]; then
  echo "[hippo-update] Auto-update daemon started (interval=${INTERVAL_SEC}s)."
  while true; do
    sleep "${INTERVAL_SEC}"
    perform_update || echo "[hippo-update] Update cycle failed; will retry after next interval." >&2
  done
else
  perform_update
fi
