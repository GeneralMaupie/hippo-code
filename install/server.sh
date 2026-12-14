#!/usr/bin/env bash
set -euo pipefail

AUTO_YES=0
DRY_RUN=0
FROM_SOURCE=0
KEEP_AWAKE=0
CREATE_SWAP=0
INSTALL_DIR=""
PUBLIC_URL=""
BIND_IP="127.0.0.1"
PORT="3773"
TUNNEL_TOKEN="${CLOUDFLARE_TUNNEL_TOKEN:-}"
HIPPO_IMAGE="${HIPPO_IMAGE:-ghcr.io/generalmaupie/hippo-code:latest}"
HIPPO_WORKER_IMAGE="${HIPPO_WORKER_IMAGE:-ghcr.io/generalmaupie/hippo-worker:latest}"
HIPPO_REPO="${HIPPO_REPO:-GeneralMaupie/hippo-code}"
HIPPO_REF="${HIPPO_REF:-main}"
HIPPO_RAW_BASE_URL="${HIPPO_RAW_BASE_URL:-https://raw.githubusercontent.com/${HIPPO_REPO}/${HIPPO_REF}}"
PROFILES=()

usage() {
  cat <<'EOF'
Usage: install/server.sh [options]

Install and start the Hippo Code control plane on a Linux server, old laptop, or macOS host.

Options:
  --yes, -y                     Non-interactive mode (accept safe defaults)
  --dry-run                     Detect hardware and print planned changes without modifying the system
  --from-source                 Build hippo-code and hippo-worker images locally from source
  --dir <path>                  Installation directory (default: /opt/hippo or ~/.local/share/hippo-server)
  --public-url <url>            Public URL for pairing links & host installer (default: http://127.0.0.1:3773)
  --profile <tunnel|auto-update> Enable optional Compose profile (repeatable)
  --tunnel-token <token>        Cloudflare Tunnel token (implies --profile tunnel if non-empty)
  --bind-ip <ip>                Host bind IP for hippo-core (default: 127.0.0.1)
  --port <port>                 Host port for hippo-core (default: 3773)
  --keep-awake                  Configure systemd-logind to ignore lid close / idle on Linux laptops
  --create-swap                 Create a 4 GB /swapfile.hippo on Linux hosts with <=8 GB RAM and low swap
  --help, -h                    Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --yes|-y)
      AUTO_YES=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --from-source)
      FROM_SOURCE=1
      shift
      ;;
    --keep-awake)
      KEEP_AWAKE=1
      shift
      ;;
    --create-swap)
      CREATE_SWAP=1
      shift
      ;;
    --dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --dir" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR="${1#--dir=}"
      shift
      ;;
    --public-url)
      [ "$#" -ge 2 ] || { echo "Missing value for --public-url" >&2; exit 2; }
      PUBLIC_URL="$2"
      shift 2
      ;;
    --public-url=*)
      PUBLIC_URL="${1#--public-url=}"
      shift
      ;;
    --profile)
      [ "$#" -ge 2 ] || { echo "Missing value for --profile" >&2; exit 2; }
      IFS=',' read -r -a split_profiles <<< "$2"
      for p in "${split_profiles[@]}"; do
        case "$p" in
          tunnel|auto-update) PROFILES+=("$p") ;;
          *) echo "Unsupported profile '${p}'. Expected 'tunnel' or 'auto-update'." >&2; exit 2 ;;
        esac
      done
      shift 2
      ;;
    --profile=*)
      val="${1#--profile=}"
      IFS=',' read -r -a split_profiles <<< "$val"
      for p in "${split_profiles[@]}"; do
        case "$p" in
          tunnel|auto-update) PROFILES+=("$p") ;;
          *) echo "Unsupported profile '${p}'. Expected 'tunnel' or 'auto-update'." >&2; exit 2 ;;
        esac
      done
      shift
      ;;
    --tunnel-token)
      [ "$#" -ge 2 ] || { echo "Missing value for --tunnel-token" >&2; exit 2; }
      TUNNEL_TOKEN="$2"
      shift 2
      ;;
    --bind-ip)
      [ "$#" -ge 2 ] || { echo "Missing value for --bind-ip" >&2; exit 2; }
      BIND_IP="$2"
      shift 2
      ;;
    --port)
      [ "$#" -ge 2 ] || { echo "Missing value for --port" >&2; exit 2; }
      PORT="$2"
      shift 2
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

log() { printf '[hippo-server-install] %s\n' "$*"; }
warn() { printf '[hippo-server-install] WARN: %s\n' "$*" >&2; }
fail() { printf '[hippo-server-install] ERROR: %s\n' "$*" >&2; exit 1; }

run_root() {
  if [ "${DRY_RUN}" -eq 1 ]; then
    log "[dry-run] sudo $*"
    return 0
  fi
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    fail "Root privileges required for: $*"
  fi
}

# Resolve local checkout if running from repository.
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
REPO_ROOT=""
if [ -n "${SCRIPT_PATH}" ] && [ -f "${SCRIPT_PATH}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${SCRIPT_PATH}")" && pwd)"
  CANDIDATE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
  if [ -f "${CANDIDATE_ROOT}/docker/docker-compose.yml" ]; then
    REPO_ROOT="${CANDIDATE_ROOT}"
  fi
fi

# Detect OS & architecture.
OS_RAW="$(uname -s)"
case "${OS_RAW}" in
  Linux) OS="linux" ;;
  Darwin) OS="darwin" ;;
  *) fail "Unsupported OS: ${OS_RAW}" ;;
esac

ARCH_RAW="$(uname -m)"
case "${ARCH_RAW}" in
  x86_64|amd64) ARCH="amd64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) fail "Unsupported architecture: ${ARCH_RAW}" ;;
esac

# Default install directory.
if [ -z "${INSTALL_DIR}" ]; then
  if [ "$(id -u)" -eq 0 ] || { [ -w "/opt" ] || command -v sudo >/dev/null 2>&1; }; then
    INSTALL_DIR="/opt/hippo"
  else
    INSTALL_DIR="${HOME}/.local/share/hippo-server"
  fi
fi

# Detect CPU, RAM, disk, swap, and battery.
if [ "${OS}" = "linux" ]; then
  CPU_CORES="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"
  RAM_MB="$(awk '/MemTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null || echo 4096)"
  SWAP_MB="$(awk '/SwapTotal:/ {printf "%d", $2 / 1024}' /proc/meminfo 2>/dev/null || echo 0)"
  if ls -d /sys/class/power_supply/BAT* >/dev/null 2>&1; then
    HAS_BATTERY=true
  else
    HAS_BATTERY=false
  fi
else
  CPU_CORES="$(sysctl -n hw.ncpu 2>/dev/null || echo 2)"
  RAM_BYTES="$(sysctl -n hw.memsize 2>/dev/null || echo 8589934592)"
  RAM_MB="$(( RAM_BYTES / 1048576 ))"
  SWAP_MB=0
  HAS_BATTERY=false
fi

probe_dir="${INSTALL_DIR}"
while [ ! -d "${probe_dir}" ] && [ "${probe_dir}" != "/" ]; do
  probe_dir="$(dirname "${probe_dir}")"
done
FREE_DISK_GB="$(df -Pk "${probe_dir}" | awk 'NR==2 {printf "%d", $4 / 1048576}' 2>/dev/null || echo 0)"

# Hardware auto-sizing.
if [ "${RAM_MB}" -le 8192 ]; then
  HIPPO_MAX_BUILDERS=1
  HIPPO_BOT_VM_MEMORY_MB=2048
  HIPPO_BOT_VM_IDLE_STOP_MIN=15
elif [ "${RAM_MB}" -le 16384 ]; then
  HIPPO_MAX_BUILDERS=2
  HIPPO_BOT_VM_MEMORY_MB=3072
  HIPPO_BOT_VM_IDLE_STOP_MIN=30
elif [ "${RAM_MB}" -le 32768 ]; then
  HIPPO_MAX_BUILDERS=3
  HIPPO_BOT_VM_MEMORY_MB=4096
  HIPPO_BOT_VM_IDLE_STOP_MIN=45
else
  if [ "${CPU_CORES}" -ge 8 ]; then
    HIPPO_MAX_BUILDERS=4
  else
    HIPPO_MAX_BUILDERS=3
  fi
  HIPPO_BOT_VM_MEMORY_MB=4096
  HIPPO_BOT_VM_IDLE_STOP_MIN=60
fi

if [ -n "${TUNNEL_TOKEN}" ]; then
  has_tunnel=0
  for p in "${PROFILES[@]+"${PROFILES[@]}"}"; do
    [ "$p" = "tunnel" ] && has_tunnel=1
  done
  [ "${has_tunnel}" -eq 0 ] && PROFILES+=("tunnel")
fi

USE_TUNNEL=0
USE_AUTO_UPDATE=0
for p in "${PROFILES[@]+"${PROFILES[@]}"}"; do
  case "$p" in
    tunnel) USE_TUNNEL=1 ;;
    auto-update) USE_AUTO_UPDATE=1 ;;
  esac
done

if [ -z "${PUBLIC_URL}" ]; then
  PUBLIC_URL="http://127.0.0.1:${PORT}"
fi
PUBLIC_URL="${PUBLIC_URL%/}"

if [ "${FROM_SOURCE}" -eq 1 ]; then
  HIPPO_IMAGE="hippo-code:local"
  HIPPO_WORKER_IMAGE="hippo-worker:local"
fi

log "Hardware detected: os=${OS} arch=${ARCH} cpus=${CPU_CORES} ram=${RAM_MB}MB swap=${SWAP_MB}MB disk_free=${FREE_DISK_GB}GB battery=${HAS_BATTERY}"
log "Auto-sized limits: HIPPO_MAX_BUILDERS=${HIPPO_MAX_BUILDERS} HIPPO_BOT_VM_MEMORY_MB=${HIPPO_BOT_VM_MEMORY_MB} HIPPO_BOT_VM_IDLE_STOP_MIN=${HIPPO_BOT_VM_IDLE_STOP_MIN}"
log "Target directory:  ${INSTALL_DIR}"
log "Public URL:        ${PUBLIC_URL}"

if [ "${FREE_DISK_GB}" -lt 10 ]; then
  warn "Low free disk space (${FREE_DISK_GB} GB). Docker images and Bot VMs recommend >= 15 GB free."
fi

# Laptop keep-awake setup (Linux + BAT*).
configure_laptop_keep_awake() {
  if [ "${OS}" != "linux" ] || [ "${HAS_BATTERY}" != "true" ]; then
    return 0
  fi
  if [ ! -d "/etc/systemd" ]; then
    return 0
  fi

  local do_keep_awake=0
  if [ "${KEEP_AWAKE}" -eq 1 ]; then
    do_keep_awake=1
  elif [ "${DRY_RUN}" -eq 1 ] || [ "${AUTO_YES}" -eq 1 ]; then
    log "Linux laptop battery detected; skipping systemd-logind lid-close override (pass --keep-awake to enable)."
    return 0
  else
    read -r -p "Laptop battery detected. Keep server awake when lid closes (/etc/systemd/logind.conf.d/99-hippo-server.conf)? [y/N] " reply
    case "${reply}" in
      y|Y|yes|YES) do_keep_awake=1 ;;
    esac
  fi

  if [ "${do_keep_awake}" -eq 1 ]; then
    if [ "${DRY_RUN}" -eq 1 ]; then
      log "[dry-run] Would write /etc/systemd/logind.conf.d/99-hippo-server.conf (HandleLidSwitch=ignore, HandleLidSwitchExternalPower=ignore, IdleAction=ignore) and reload systemd-logind."
      return 0
    fi
    log "Configuring systemd-logind keep-awake policy..."
    run_root mkdir -p /etc/systemd/logind.conf.d /etc/hippo-server
    printf '%s\n' \
      '[Login]' \
      'HandleLidSwitch=ignore' \
      'HandleLidSwitchExternalPower=ignore' \
      'IdleAction=ignore' | run_root tee /etc/systemd/logind.conf.d/99-hippo-server.conf >/dev/null
    run_root touch /etc/hippo-server/logind-modified
    if command -v systemctl >/dev/null 2>&1; then
      run_root systemctl reload systemd-logind 2>/dev/null \
        || run_root systemctl kill -s HUP systemd-logind 2>/dev/null \
        || true
    fi
  fi
}

# Optional 4 GB swapfile on <= 8 GB RAM Linux hosts with low swap.
configure_swapfile() {
  if [ "${OS}" != "linux" ] || [ "${RAM_MB}" -gt 8192 ] || [ "${SWAP_MB}" -ge 2048 ]; then
    return 0
  fi
  if [ -f "/swapfile.hippo" ]; then
    return 0
  fi

  local do_swap=0
  if [ "${CREATE_SWAP}" -eq 1 ]; then
    do_swap=1
  elif [ "${DRY_RUN}" -eq 1 ] || [ "${AUTO_YES}" -eq 1 ]; then
    log "System has ${RAM_MB} MB RAM and ${SWAP_MB} MB swap; pass --create-swap (or run interactively) to add a 4 GB swapfile."
    return 0
  else
    read -r -p "System has ${RAM_MB} MB RAM and ${SWAP_MB} MB swap. Create a 4 GB swapfile at /swapfile.hippo? [y/N] " reply
    case "${reply}" in
      y|Y|yes|YES) do_swap=1 ;;
    esac
  fi

  if [ "${do_swap}" -eq 1 ]; then
    if [ "${DRY_RUN}" -eq 1 ]; then
      log "[dry-run] Would create 4 GB swapfile at /swapfile.hippo and enable swapon."
      return 0
    fi
    log "Creating 4 GB swapfile at /swapfile.hippo..."
    if command -v fallocate >/dev/null 2>&1; then
      run_root fallocate -l 4G /swapfile.hippo || run_root dd if=/dev/zero of=/swapfile.hippo bs=1M count=4096 status=progress
    else
      run_root dd if=/dev/zero of=/swapfile.hippo bs=1M count=4096 status=progress
    fi
    run_root chmod 0600 /swapfile.hippo
    run_root mkswap /swapfile.hippo >/dev/null
    run_root swapon /swapfile.hippo
    run_root mkdir -p /etc/hippo-server
    run_root touch /etc/hippo-server/swapfile-created
    if [ -f /etc/fstab ] && ! grep -q '^/swapfile\.hippo ' /etc/fstab; then
      printf '/swapfile.hippo none swap sw 0 0\n' | run_root tee -a /etc/fstab >/dev/null
    fi
  fi
}

ensure_docker() {
  local has_docker=0
  local has_compose=0
  command -v docker >/dev/null 2>&1 && has_docker=1
  if [ "${has_docker}" -eq 1 ] && docker compose version >/dev/null 2>&1; then
    has_compose=1
  fi

  if [ "${has_docker}" -eq 1 ] && [ "${has_compose}" -eq 1 ]; then
    log "Docker + Compose v2 detected: $(docker compose version 2>/dev/null | head -n 1)"
    return 0
  fi

  if [ "${DRY_RUN}" -eq 1 ]; then
    if [ "${OS}" = "linux" ]; then
      log "[dry-run] Docker or Compose v2 missing; would install via https://get.docker.com"
      return 0
    else
      log "[dry-run] Docker Desktop / Compose v2 required on macOS."
      return 0
    fi
  fi

  if [ "${OS}" = "darwin" ]; then
    fail "Docker with Compose v2 is required on macOS. Install Docker Desktop or OrbStack and re-run."
  fi

  log "Installing Docker Engine + Compose v2..."
  if [ "$(id -u)" -eq 0 ]; then
    curl -fsSL https://get.docker.com | sh
  else
    curl -fsSL https://get.docker.com | sudo sh
  fi
  if command -v systemctl >/dev/null 2>&1; then
    run_root systemctl enable --now docker || true
  fi
  if [ "$(id -u)" -ne 0 ] && id -nG "${USER}" 2>/dev/null | grep -qv '\bdocker\b'; then
    run_root usermod -aG docker "${USER}" || true
  fi
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 installation failed."
}

configure_laptop_keep_awake
configure_swapfile
ensure_docker

if [ "${USE_TUNNEL}" -eq 1 ] && [ -z "${TUNNEL_TOKEN}" ]; then
  if [ "${DRY_RUN}" -eq 1 ]; then
    log "[dry-run] Tunnel profile enabled (CLOUDFLARE_TUNNEL_TOKEN would be configured in ${INSTALL_DIR}/.env)."
  elif [ "${AUTO_YES}" -eq 0 ]; then
    read -r -p "Enter CLOUDFLARE_TUNNEL_TOKEN (leave blank to configure later in .env): " TUNNEL_TOKEN
  else
    warn "--profile tunnel requested without --tunnel-token; set CLOUDFLARE_TUNNEL_TOKEN in ${INSTALL_DIR}/.env before starting cloudflared."
  fi
fi

# Dry-run exits cleanly after displaying full deployment plan.
if [ "${DRY_RUN}" -eq 1 ]; then
  log "[dry-run] Would prepare ${INSTALL_DIR} with docker-compose.yml, scripts/hippo-update.sh, and .env:"
  cat <<EOF
[dry-run] --- ${INSTALL_DIR}/.env ---
PUBLIC_URL=${PUBLIC_URL}
HIPPO_BIND_IP=${BIND_IP}
HIPPO_PORT=${PORT}
HIPPO_IMAGE=${HIPPO_IMAGE}
HIPPO_WORKER_IMAGE=${HIPPO_WORKER_IMAGE}
HIPPO_MAX_BUILDERS=${HIPPO_MAX_BUILDERS}
HIPPO_BOT_VM_MEMORY_MB=${HIPPO_BOT_VM_MEMORY_MB}
HIPPO_BOT_VM_IDLE_STOP_MIN=${HIPPO_BOT_VM_IDLE_STOP_MIN}
HIPPO_AUTO_UPDATE=$([ "${USE_AUTO_UPDATE}" -eq 1 ] && echo true || echo false)
T3CODE_TELEMETRY_ENABLED=false
COMPOSE_PROJECT_NAME=hippo-code
EOF
  if [ "${FROM_SOURCE}" -eq 1 ]; then
    log "[dry-run] Would build ${HIPPO_IMAGE} (docker/Dockerfile) and ${HIPPO_WORKER_IMAGE} (docker/Dockerfile.worker) from source."
  fi
  log "[dry-run] Would install hippo-server helper to /usr/local/bin/hippo-server (or ~/.local/bin/hippo-server)."
  log "[dry-run] Would run docker compose up -d (profiles: ${PROFILES[*]:-none}) and wait for http://127.0.0.1:${PORT}/api/health."
  log "[dry-run] Client setup command: curl -fsSL ${PUBLIC_URL}/install/host.sh | bash -s -- --server ${PUBLIC_URL}"
  exit 0
fi

# Create install directory owned by current user when possible.
if [ ! -d "${INSTALL_DIR}" ]; then
  if mkdir -p "${INSTALL_DIR}" 2>/dev/null; then
    :
  else
    run_root mkdir -p "${INSTALL_DIR}"
    run_root chown -R "$(id -u):$(id -g)" "${INSTALL_DIR}"
  fi
fi
mkdir -p "${INSTALL_DIR}/scripts"

fetch_or_copy() {
  local rel_path="$1"
  local dest_path="$2"
  if [ -n "${REPO_ROOT}" ] && [ -f "${REPO_ROOT}/${rel_path}" ]; then
    cp -f "${REPO_ROOT}/${rel_path}" "${dest_path}"
  else
    curl -fsSL "${HIPPO_RAW_BASE_URL}/${rel_path}" -o "${dest_path}"
  fi
}

log "Installing Compose manifest and helper scripts into ${INSTALL_DIR}..."
fetch_or_copy "docker/docker-compose.yml" "${INSTALL_DIR}/docker-compose.yml"
fetch_or_copy "docker/scripts/hippo-update.sh" "${INSTALL_DIR}/scripts/hippo-update.sh"
chmod 0755 "${INSTALL_DIR}/scripts/hippo-update.sh"

# Install hippo-server management CLI.
helper_tmp="$(mktemp)"
trap 'rm -f "${helper_tmp}"' EXIT
fetch_or_copy "docker/bin/hippo-server" "${helper_tmp}"
chmod 0755 "${helper_tmp}"

if [ -w "/usr/local/bin" ]; then
  cp -f "${helper_tmp}" /usr/local/bin/hippo-server
  chmod 0755 /usr/local/bin/hippo-server
  HIPPO_SERVER_BIN="/usr/local/bin/hippo-server"
elif command -v sudo >/dev/null 2>&1 && [ "${OS}" = "linux" ]; then
  run_root cp -f "${helper_tmp}" /usr/local/bin/hippo-server
  run_root chmod 0755 /usr/local/bin/hippo-server
  HIPPO_SERVER_BIN="/usr/local/bin/hippo-server"
else
  mkdir -p "${HOME}/.local/bin"
  cp -f "${helper_tmp}" "${HOME}/.local/bin/hippo-server"
  chmod 0755 "${HOME}/.local/bin/hippo-server"
  HIPPO_SERVER_BIN="${HOME}/.local/bin/hippo-server"
fi

# Persist install directory metadata for hippo-server.
if [ -w "/etc" ] || { command -v sudo >/dev/null 2>&1 && [ "${OS}" = "linux" ]; }; then
  run_root mkdir -p /etc/hippo-server
  printf '%s\n' "${INSTALL_DIR}" | run_root tee /etc/hippo-server/install-dir >/dev/null
fi
mkdir -p "${XDG_CONFIG_HOME:-${HOME}/.config}/hippo-server"
printf '%s\n' "${INSTALL_DIR}" > "${XDG_CONFIG_HOME:-${HOME}/.config}/hippo-server/install-dir"

# Preserve existing .env if present? Back it up before regenerating.
if [ -f "${INSTALL_DIR}/.env" ]; then
  cp -f "${INSTALL_DIR}/.env" "${INSTALL_DIR}/.env.bak.$(date -u +%Y%m%dT%H%M%SZ)"
fi

cat > "${INSTALL_DIR}/.env" <<EOF
PUBLIC_URL=${PUBLIC_URL}
HIPPO_BIND_IP=${BIND_IP}
HIPPO_PORT=${PORT}
HIPPO_IMAGE=${HIPPO_IMAGE}
HIPPO_WORKER_IMAGE=${HIPPO_WORKER_IMAGE}
HIPPO_VM_DOCKER_RUNTIME=${HIPPO_VM_DOCKER_RUNTIME:-}
HIPPO_SANDBOX_NETWORK=${HIPPO_SANDBOX_NETWORK:-hippo-sandboxes}
HIPPO_MAX_BUILDERS=${HIPPO_MAX_BUILDERS}
HIPPO_BOT_VM_MEMORY_MB=${HIPPO_BOT_VM_MEMORY_MB}
HIPPO_BOT_VM_IDLE_STOP_MIN=${HIPPO_BOT_VM_IDLE_STOP_MIN}
HIPPO_INSTALL_CLAUDE_CODE=${HIPPO_INSTALL_CLAUDE_CODE:-true}
T3CODE_TELEMETRY_ENABLED=false
CLOUDFLARE_TUNNEL_TOKEN=${TUNNEL_TOKEN}
HIPPO_AUTO_UPDATE=$([ "${USE_AUTO_UPDATE}" -eq 1 ] && echo true || echo false)
HIPPO_UPDATE_INTERVAL_SEC=${HIPPO_UPDATE_INTERVAL_SEC:-21600}
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-hippo-code}
EOF
chmod 0600 "${INSTALL_DIR}/.env"

# Build from source if requested.
if [ "${FROM_SOURCE}" -eq 1 ]; then
  src_dir="${REPO_ROOT}"
  if [ -z "${src_dir}" ]; then
    src_dir="${INSTALL_DIR}/src"
    if [ -d "${src_dir}/.git" ]; then
      git -C "${src_dir}" pull --ff-only
    else
      git clone --depth 1 --branch "${HIPPO_REF}" "https://github.com/${HIPPO_REPO}.git" "${src_dir}"
    fi
  fi
  log "Building ${HIPPO_IMAGE} from ${src_dir}..."
  docker build -f "${src_dir}/docker/Dockerfile" -t "${HIPPO_IMAGE}" "${src_dir}"
  log "Building ${HIPPO_WORKER_IMAGE} from ${src_dir}..."
  docker build -f "${src_dir}/docker/Dockerfile.worker" -t "${HIPPO_WORKER_IMAGE}" "${src_dir}"
fi

compose_args=(-f "${INSTALL_DIR}/docker-compose.yml" --env-file "${INSTALL_DIR}/.env")
[ "${USE_TUNNEL}" -eq 1 ] && compose_args+=(--profile tunnel)
[ "${USE_AUTO_UPDATE}" -eq 1 ] && compose_args+=(--profile auto-update)

if [ "${FROM_SOURCE}" -eq 0 ]; then
  log "Pulling container images..."
  docker compose "${compose_args[@]}" pull
  docker pull "${HIPPO_WORKER_IMAGE}" >/dev/null 2>&1 || true
fi

log "Starting Hippo Code stack..."
docker compose "${compose_args[@]}" up -d

log "Waiting for http://127.0.0.1:${PORT}/api/health..."
healthy=0
for _ in $(seq 1 45); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 2
done

if [ "${healthy}" -ne 1 ]; then
  warn "Server did not pass /api/health within 90s. Check logs with: hippo-server logs"
  exit 1
fi

log "Server is healthy! Minting initial pairing link..."
PAIRING_URL="$(docker compose "${compose_args[@]}" exec -T hippo-core hippo-pairing-link 2>/dev/null || true)"

echo ""
echo "================================================================="
echo "  Hippo Code Server Ready"
echo "================================================================="
echo "  Public URL:    ${PUBLIC_URL}"
echo "  Manage server: ${HIPPO_SERVER_BIN} status | logs | pair | update | backup"
if [ -n "${PAIRING_URL}" ]; then
  echo "  Pairing link:  ${PAIRING_URL}"
  if command -v qrencode >/dev/null 2>&1; then
    echo ""
    qrencode -t ANSIUTF8 "${PAIRING_URL}" || true
  fi
fi
echo ""
echo "  Connect a client workstation:"
echo "    curl -fsSL ${PUBLIC_URL}/install/host.sh | bash -s -- --server ${PUBLIC_URL}"
echo "================================================================="
