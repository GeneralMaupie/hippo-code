#!/usr/bin/env bash
set -euo pipefail

MODE="client"
SERVER_URL="${HIPPO_SERVER_URL:-${PUBLIC_URL:-}}"
PAIR_TOKEN=""
LINK_LOCAL=0
PAIRING_CODE=""
WORKER_IMAGE="${HIPPO_WORKER_IMAGE:-ghcr.io/generalmaupie/hippo-worker:latest}"
WORKER_NAME=""
WORKER_PORT="${HIPPO_WORKER_PORT:-3774}"
WORKER_BIND_IP="${HIPPO_WORKER_BIND_IP:-127.0.0.1}"
BIN_DIR="${HIPPO_BIN_DIR:-${HOME}/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/hippo"
DRY_RUN=0
AUTO_YES=0

usage() {
  cat <<'EOF'
Usage: install/host.sh [options]

Connect a macOS/Linux workstation to a Hippo Code server (Client mode, default),
or launch and register a containerized Hippo Worker node (Worker mode).

Client mode options:
  --server <url>            Hippo Code server PUBLIC_URL (for example https://hippo.example.com)
  --pair <token>            Optional pairing token to store/pair immediately
  --link-local              Link an existing local t3/hippo environment to --server
  --bin-dir <dir>           Where to install the `hippo` wrapper (default: ~/.local/bin)

Worker mode options:
  --worker                  Launch a local `hippo-worker` Docker container and link it as a compute node
  --server <url>            Hippo Code control-plane URL
  --pairing-code <code>     Pairing code minted from `hippo-server pair`
  --worker-image <image>    Worker Docker image (default: ghcr.io/generalmaupie/hippo-worker:latest)
  --worker-name <name>      Container name (default: hippo-worker-<hostname>)
  --worker-port <port>      Host port mapped to worker 3773 (default: 3774)
  --worker-bind-ip <ip>     Host bind IP for worker port (default: 127.0.0.1)

General options:
  --dry-run                 Print planned actions without changing files or containers
  --yes, -y                 Non-interactive mode
  --help, -h                Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --worker)
      MODE="worker"
      shift
      ;;
    --server|--public-url)
      [ "$#" -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
      SERVER_URL="$2"
      shift 2
      ;;
    --server=*|--public-url=*)
      SERVER_URL="${1#*=}"
      shift
      ;;
    --pair)
      [ "$#" -ge 2 ] || { echo "Missing value for --pair" >&2; exit 2; }
      PAIR_TOKEN="$2"
      shift 2
      ;;
    --pair=*)
      PAIR_TOKEN="${1#--pair=}"
      shift
      ;;
    --link-local)
      LINK_LOCAL=1
      shift
      ;;
    --pairing-code)
      [ "$#" -ge 2 ] || { echo "Missing value for --pairing-code" >&2; exit 2; }
      PAIRING_CODE="$2"
      shift 2
      ;;
    --pairing-code=*)
      PAIRING_CODE="${1#--pairing-code=}"
      shift
      ;;
    --worker-image)
      [ "$#" -ge 2 ] || { echo "Missing value for --worker-image" >&2; exit 2; }
      WORKER_IMAGE="$2"
      shift 2
      ;;
    --worker-name)
      [ "$#" -ge 2 ] || { echo "Missing value for --worker-name" >&2; exit 2; }
      WORKER_NAME="$2"
      shift 2
      ;;
    --worker-port)
      [ "$#" -ge 2 ] || { echo "Missing value for --worker-port" >&2; exit 2; }
      WORKER_PORT="$2"
      shift 2
      ;;
    --worker-bind-ip)
      [ "$#" -ge 2 ] || { echo "Missing value for --worker-bind-ip" >&2; exit 2; }
      WORKER_BIND_IP="$2"
      shift 2
      ;;
    --bin-dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --bin-dir" >&2; exit 2; }
      BIN_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --yes|-y)
      AUTO_YES=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

log() { printf '[hippo-host] %s\n' "$*"; }
warn() { printf '[hippo-host] WARN: %s\n' "$*" >&2; }
fail() { printf '[hippo-host] ERROR: %s\n' "$*" >&2; exit 1; }

if [ -z "${SERVER_URL}" ]; then
  if [ "${DRY_RUN}" -eq 0 ] && [ "${AUTO_YES}" -eq 0 ] && [ -t 0 ]; then
    read -r -p "Enter Hippo Code server URL (e.g. https://hippo.example.com): " SERVER_URL
  fi
fi
[ -n "${SERVER_URL}" ] || fail "Server URL is required. Pass --server <url>."
SERVER_URL="${SERVER_URL%/}"

case "${SERVER_URL}" in
  http://*|https://*) ;;
  *) fail "Server URL must start with http:// or https:// (got: ${SERVER_URL})" ;;
esac

if [ "${MODE}" = "worker" ]; then
  [ -n "${PAIRING_CODE}" ] || fail "Worker mode requires --pairing-code <code>."
  if [ -z "${WORKER_NAME}" ]; then
    short_host="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo local)"
    short_host="$(printf '%s' "${short_host}" | tr -cs '[:alnum:]-_' '-' | sed 's/^-//;s/-$//')"
    WORKER_NAME="hippo-worker-${short_host:-local}"
  fi
  WORKER_VOLUME="${WORKER_NAME}_data"

  if [ "${DRY_RUN}" -eq 1 ]; then
    log "[dry-run] Mode: worker"
    log "[dry-run] Control plane: ${SERVER_URL}"
    log "[dry-run] Worker image:  ${WORKER_IMAGE}"
    log "[dry-run] Container:     ${WORKER_NAME} (${WORKER_BIND_IP}:${WORKER_PORT} -> 3773, volume ${WORKER_VOLUME}:/data)"
    log "[dry-run] Would pull ${WORKER_IMAGE}, start container with HIPPO_WORKER_BOOTSTRAP_SECRET, wait for /api/health, and run:"
    log "[dry-run]   docker exec ${WORKER_NAME} hippo environment link ${SERVER_URL} --pairing-code <redacted> --access auto"
    exit 0
  fi

  command -v docker >/dev/null 2>&1 || fail "Docker is required for worker mode."
  docker info >/dev/null 2>&1 || fail "Docker daemon is not running."

  if command -v openssl >/dev/null 2>&1; then
    BOOTSTRAP_SECRET="$(openssl rand -hex 32)"
  else
    BOOTSTRAP_SECRET="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  fi

  log "Pulling worker image ${WORKER_IMAGE}..."
  docker pull "${WORKER_IMAGE}"

  if docker inspect "${WORKER_NAME}" >/dev/null 2>&1; then
    log "Replacing existing container ${WORKER_NAME}..."
    docker rm -f "${WORKER_NAME}" >/dev/null
  fi

  log "Starting worker container ${WORKER_NAME}..."
  docker run -d \
    --name "${WORKER_NAME}" \
    --restart unless-stopped \
    -p "${WORKER_BIND_IP}:${WORKER_PORT}:3773" \
    -v "${WORKER_VOLUME}:/data" \
    -e "T3CODE_HOST=0.0.0.0" \
    -e "T3CODE_PORT=3773" \
    -e "T3CODE_TELEMETRY_ENABLED=false" \
    -e "HIPPO_WORKER_MODE=true" \
    -e "HIPPO_WORKER_NAME=${WORKER_NAME}" \
    -e "HIPPO_CONTROL_PLANE_URL=${SERVER_URL}" \
    -e "HIPPO_CONTROL_PLANE_PAIRING_CODE=${PAIRING_CODE}" \
    -e "HIPPO_WORKER_BOOTSTRAP_SECRET=${BOOTSTRAP_SECRET}" \
    "${WORKER_IMAGE}" >/dev/null

  log "Waiting for worker health on http://127.0.0.1:${WORKER_PORT}/api/health..."
  worker_ready=0
  for _ in $(seq 1 45); do
    if curl -fsS "http://127.0.0.1:${WORKER_PORT}/api/health" >/dev/null 2>&1 \
      || curl -fsS "http://127.0.0.1:${WORKER_PORT}/.well-known/t3/environment" >/dev/null 2>&1; then
      worker_ready=1
      break
    fi
    sleep 2
  done
  [ "${worker_ready}" -eq 1 ] || fail "Worker container ${WORKER_NAME} did not become ready. Check: docker logs ${WORKER_NAME}"

  log "Registering worker ${WORKER_NAME} as linked compute node for ${SERVER_URL}..."
  # Entrypoint may have already linked in background; check before running link again.
  if ! docker exec "${WORKER_NAME}" hippo environment list --json 2>/dev/null | grep -q "${SERVER_URL}"; then
    docker exec "${WORKER_NAME}" hippo environment link "${SERVER_URL}" \
      --pairing-code "${PAIRING_CODE}" \
      --access auto
  fi

  log "Worker ${WORKER_NAME} is running and linked to ${SERVER_URL}."
  exit 0
fi

# Client mode (default).
CLIENT_ENV="${CONFIG_DIR}/client.env"
HIPPO_WRAPPER="${BIN_DIR}/hippo"

if [ "${DRY_RUN}" -eq 1 ]; then
  log "[dry-run] Mode: client"
  log "[dry-run] Server URL:  ${SERVER_URL}"
  log "[dry-run] Config file: ${CLIENT_ENV}"
  log "[dry-run] Wrapper bin: ${HIPPO_WRAPPER}"
  [ -n "${PAIR_TOKEN}" ] && log "[dry-run] Would store pairing token and print ${SERVER_URL}/pair#token=<redacted>"
  [ "${LINK_LOCAL}" -eq 1 ] && log "[dry-run] Would link local t3/hippo environment to ${SERVER_URL} if available."
  exit 0
fi

mkdir -p "${CONFIG_DIR}" "${BIN_DIR}"

cat > "${CLIENT_ENV}" <<EOF
HIPPO_SERVER_URL=${SERVER_URL}
HIPPO_PAIRING_TOKEN=${PAIR_TOKEN}
EOF
chmod 0600 "${CLIENT_ENV}"

cat > "${HIPPO_WRAPPER}" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

CONFIG_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/hippo"
CLIENT_ENV="${CONFIG_DIR}/client.env"

if [ -f "${CLIENT_ENV}" ]; then
  set -a
  # shellcheck disable=SC1090
  source "${CLIENT_ENV}"
  set +a
fi

SERVER_URL="${HIPPO_SERVER_URL:-}"
PAIRING_TOKEN="${HIPPO_PAIRING_TOKEN:-}"

open_url() {
  local target="$1"
  if [ "$(uname -s)" = "Darwin" ] && command -v open >/dev/null 2>&1; then
    open "${target}"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${target}" >/dev/null 2>&1 &
  else
    printf 'Open in browser: %s\n' "${target}"
  fi
}

require_server() {
  if [ -z "${SERVER_URL}" ]; then
    echo "hippo: no server configured. Run: hippo server <url>" >&2
    exit 1
  fi
}

cmd="${1:-open}"
[ "$#" -gt 0 ] && shift || true

case "${cmd}" in
  open)
    require_server
    if [ -n "${PAIRING_TOKEN}" ]; then
      open_url "${SERVER_URL%/}/pair#token=${PAIRING_TOKEN}"
    else
      open_url "${SERVER_URL%/}"
    fi
    ;;
  pair)
    require_server
    token="${1:-${PAIRING_TOKEN}}"
    if [ -n "${token}" ]; then
      url="${SERVER_URL%/}/pair#token=${token}"
      printf '%s\n' "${url}"
      open_url "${url}"
    else
      open_url "${SERVER_URL%/}/pair"
    fi
    ;;
  status|health)
    require_server
    curl -fsS "${SERVER_URL%/}/api/health" 2>/dev/null || curl -fsS "${SERVER_URL%/}/.well-known/t3/environment"
    echo ""
    ;;
  server)
    if [ "$#" -eq 0 ]; then
      printf '%s\n' "${SERVER_URL:-<unset>}"
    else
      mkdir -p "${CONFIG_DIR}"
      cat > "${CLIENT_ENV}" <<CONF
HIPPO_SERVER_URL=${1%/}
HIPPO_PAIRING_TOKEN=${PAIRING_TOKEN}
CONF
      chmod 0600 "${CLIENT_ENV}"
      printf 'Configured server: %s\n' "${1%/}"
    fi
    ;;
  api)
    require_server
    [ "$#" -ge 1 ] || { echo "Usage: hippo api <path> [curl-args...]" >&2; exit 2; }
    path="$1"
    shift
    curl -fsS "${SERVER_URL%/}${path}" "$@"
    echo ""
    ;;
  link-local)
    require_server
    if command -v t3 >/dev/null 2>&1; then
      exec t3 environment link "${SERVER_URL%/}" "$@"
    else
      echo "hippo: local 't3' CLI not found; pass '--worker' to install/host.sh to link a Docker worker." >&2
      exit 1
    fi
    ;;
  env)
    printf 'HIPPO_SERVER_URL=%s\nCONFIG_FILE=%s\n' "${SERVER_URL}" "${CLIENT_ENV}"
    ;;
  help|--help|-h)
    cat <<'HELP'
Usage: hippo <command> [args]

Commands:
  open                 Open the configured Hippo Code server in your browser
  pair [token]         Open/print pairing URL for the configured server
  status | health      Query server health endpoint
  server [url]         Show or update the configured server URL
  api <path> [args]    Send an HTTP request to the server via curl
  link-local [args]    Link local `t3` environment to the remote server
  env                  Print current client configuration
HELP
    ;;
  *)
    echo "hippo: unknown command '${cmd}'. Run 'hippo help'." >&2
    exit 2
    ;;
esac
EOF
chmod 0755 "${HIPPO_WRAPPER}"

if [ -n "${PAIR_TOKEN}" ]; then
  log "Pairing link ready: ${SERVER_URL}/pair#token=${PAIR_TOKEN}"
fi

if [ "${LINK_LOCAL}" -eq 1 ]; then
  if command -v t3 >/dev/null 2>&1; then
    if [ -n "${PAIR_TOKEN}" ]; then
      t3 environment link "${SERVER_URL}" --pairing-code "${PAIR_TOKEN}" --access auto || warn "Failed to link local t3 environment."
    else
      warn "--link-local requires --pair <pairing-code> when linking automatically."
    fi
  else
    warn "Local 't3' CLI not found on PATH; skipping --link-local."
  fi
fi

log "Installed hippo client wrapper at ${HIPPO_WRAPPER}"
case ":${PATH}:" in
  *":${BIN_DIR}:"*)
    log "Run 'hippo status' or 'hippo open' to connect to ${SERVER_URL}."
    ;;
  *)
    log "Add ${BIN_DIR} to your PATH to run 'hippo' from any shell:"
    echo "  export PATH=\"\$PATH:${BIN_DIR}\""
    ;;
esac
