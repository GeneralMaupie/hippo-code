# Hippo Code — Super Simple Install Guide

Welcome! This guide explains how to set up **Hippo Code** from scratch in plain English — no Docker or Linux admin background needed.

> **Note:** Hippo Code is an unofficial, self-hosted fork of T3 Code (not affiliated with T3 Tools, Inc. — see [`TRADEMARK.md`](../TRADEMARK.md)).

---

## 1. What You Need

1. **A machine to act as your server** (an old Linux laptop, mini PC, homelab server, or Mac) with:
   - At least **4 GB RAM** (more lets multiple bots run at once) and **15 GB free disk space**
   - **Docker + Docker Compose v2** installed (Linux Ubuntu/Debian users can install Docker in one step via `curl -fsSL https://get.docker.com | sh`, or follow Docker Desktop on macOS)
2. **Your everyday computer or phone** (Windows, macOS, or Linux) to open the Hippo Code UI.
3. **At least one AI coding agent account/key** (Claude Code, OpenAI Codex, or OpenCode). Hippo Code drives the subscriptions and keys you already own.

---

## 2. How It Works (30-Second Overview)

```text
  [ Your Laptop / Phone ]
            │
            │  Browser UI (/ & /factory) or `hippo` CLI
            ▼
  [ Hippo Code Server ]   <-- Runs 24/7 on your server or old laptop
            │
            │  Spawns isolated sandboxes via scoped Docker proxy
            ▼
  [ Bot Worker VMs ]      <-- AI bots write code, verify live apps, and ask you before merging PRs
```

Your server runs inside Docker, saves all threads/databases in one Docker volume (`hippo_data`), and lets bots spin up isolated worker containers without touching your host machine.

---

## 3. Step 1 — Install the Server (Old Laptop, Linux, or Mac)

Open a terminal on your server machine and pick **one** command below:

### Option A: Regular Linux Server or Mac

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | bash
```

### Option B: Old Laptop (Recommended!)

Keeps the laptop running when you close the lid (`--keep-awake`) and adds a 4 GB swap file if RAM is <= 8 GB (`--create-swap`):

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | bash -s -- --keep-awake --create-swap
```

### Option C: Private Repo or Local Source Build

If your GitHub repo or GHCR packages are private, clone the repo and pass `--from-source` so it builds the Docker images right on your machine:

```bash
git clone https://github.com/GeneralMaupie/hippo-code.git
cd hippo-code
bash install/server.sh --from-source --keep-awake --create-swap
```

### Want to Preview First Without Changing Anything?

Add `--dry-run --yes` to see what hardware limits (`HIPPO_MAX_BUILDERS`, `HIPPO_BOT_VM_MEMORY_MB`) the installer picks automatically:

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | bash -s -- --dry-run --yes
```

When installation finishes, it prints your **Public URL**, a one-time **Pairing link** (`#token=...`), and a QR code if `qrencode` is installed.

---

## 4. Step 2 — Open Hippo Code & Reach It From Other Devices

Pick how you want to connect to your server:

### 1. Same Machine (Default)

Open the Pairing link printed by the installer (looks like `http://127.0.0.1:3773/#token=...`).
Need a fresh link later? Run:

```bash
hippo-server pair
```

Show a QR code for your phone:

```bash
hippo-server pair --qr
```

### 2. Same Wi-Fi / Home Network

Find your server's local IP (for example `192.168.1.50`), then run the installer (or re-run `install/server.sh`) with `--bind-ip` and `--public-url`:

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | \
  bash -s -- --keep-awake --create-swap --bind-ip 0.0.0.0 --public-url http://192.168.1.50:3773
```

_(Make sure port `3773` is allowed through your local firewall, e.g. `sudo ufw allow 3773/tcp` if UFW is enabled.)_

### 3. Anywhere on the Internet (Free Cloudflare Tunnel — Recommended)

No port forwarding needed:

1. Create a free tunnel in the Cloudflare Zero Trust dashboard pointing your domain (e.g. `https://hippo.example.com`) to `http://hippo-core:3773` and copy your tunnel token.
2. Pass `--public-url` and `--tunnel-token`:

```bash
curl -fsSL https://raw.githubusercontent.com/GeneralMaupie/hippo-code/main/install/server.sh | \
  bash -s -- --keep-awake --create-swap \
  --public-url https://hippo.example.com \
  --tunnel-token YOUR_CLOUDFLARE_TUNNEL_TOKEN
```

_(Using Tailscale? Bind `--bind-ip <tailscale-ip>` or point Tailscale Serve to `http://127.0.0.1:3773` and set `--public-url` to your `https://<machine>.ts.net` URL.)_

---

## 5. Step 3 — Sign In to Your AI Coding Agent (1-Time Setup)

Your credentials are saved inside the persistent `/data` Docker volume, so you only sign in once.

Run your preferred agent login inside the `hippo-core` container (if you installed without `sudo`, replace `/opt/hippo` below with `~/.local/share/hippo-server`):

- **Claude Code** _(installed automatically on first boot — wait ~30–60 seconds after server start before running)_:

  ```bash
  docker compose -f /opt/hippo/docker-compose.yml exec hippo-core claude auth login
  ```

- **OpenAI Codex CLI:**

  ```bash
  docker compose -f /opt/hippo/docker-compose.yml exec hippo-core codex login
  ```

- **OpenCode:**

  ```bash
  docker compose -f /opt/hippo/docker-compose.yml exec hippo-core opencode
  ```

---

## 6. Step 4 — Connect Your Everyday Computer (Optional)

Run one command on your **workstation** to install the `hippo` command pointing at your server (also available to copy from **Factory → Connect a Host** inside the web app):

- **Linux / macOS:**

  ```bash
  curl -fsSL https://YOUR-SERVER-URL/install/host.sh | bash
  ```

- **Windows (PowerShell):**

  ```powershell
  irm https://YOUR-SERVER-URL/install/host.ps1 | iex
  ```

_(Replace `YOUR-SERVER-URL` with your server URL, e.g. `https://hippo.example.com` or `http://192.168.1.50:3773`.)_

### Optional: Attach an Extra Machine as a Compute Worker

Want a second beefy PC to run extra worker sandboxes?

1. Mint a pairing code on your controller:
   ```bash
   hippo-server pair
   ```
2. Run the host script with `--worker` (Linux/macOS) or `-Worker` (Windows):
   ```bash
   curl -fsSL https://YOUR-SERVER-URL/install/host.sh | \
     bash -s -- --worker --server https://YOUR-SERVER-URL --pairing-code YOUR_CODE
   ```
   ```powershell
   & ([scriptblock]::Create((irm https://YOUR-SERVER-URL/install/host.ps1))) -Worker -Server https://YOUR-SERVER-URL -PairingCode YOUR_CODE
   ```

---

## 7. Step 5 — Using the Software Factory (`/factory`)

Click **Factory** in the left sidebar (or visit `/factory`) to watch and steer autonomous bots:

- **Bots & VMs tab:** Shows your 6 starter bots (`benny-triage`, `outer-loop-architect`, `inner-loop-builder`, `live-verifier`, `adversarial-reviewer`, `factory-improver`) and each bot's isolated sandbox VM status.
- **Blueprints tab:** Enable/disable workflows (`01-benny-triage` through `06-factory-self-improve`), view webhook URLs, and choose how much autonomy each pipeline gets:
  - `observe` — review/comment only
  - `draft_verify` — build, open Draft PRs, and run live verification (safe default)
  - `ready_babysit` — watch CI and prep PRs, asking you before merge
  - `auto_merge` — auto-merge clean PRs when checks & guardrails allow
- **Approvals Inbox tab:** Bots pause here whenever a Reviewer Guard policy requires human sign-off (`merge_pr`, pushing default branches, etc.) — review details and click **Approve** or **Deny**.
- **Factory Runs tab:** Track live runs, child workflow dispatches, and attached verification screenshots/logs.

---

## 8. Everyday Command Cheat Sheet (`hippo-server`)

Run these directly on your **server**:

| Command                  | What it does                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `hippo-server status`    | Check if containers are healthy, view Public URL, swap, and keep-awake status         |
| `hippo-server logs`      | Follow live logs from the server (`hippo-server logs hippo-core` for just core)       |
| `hippo-server pair`      | Print a fresh browser pairing link (`--qr` for phone QR, `--json` for scripts)        |
| `hippo-server backup`    | Save a clean SQLite database snapshot into `/data/backups` inside the volume          |
| `hippo-server restore`   | List backups or pass a snapshot filename to restore the database                      |
| `hippo-server update`    | Auto-backup DB, pull latest images, restart, and roll back automatically if unhealthy |
| `hippo-server uninstall` | Stop Hippo Code containers (`--purge` also deletes volumes, swapfile, and files)      |

Want automatic background updates every 6 hours? Pass `--profile auto-update` when running `install/server.sh`.

---

## 9. Troubleshooting Top 5 Issues

1. **"permission denied" when talking to Docker (Linux):**
   Run `sudo usermod -aG docker "$USER"`, then log out and back in (or run the installer with `sudo`).
2. **`docker pull ghcr.io/generalmaupie/hippo-code:latest` fails ("unauthorized" / not found):**
   Your fork or GHCR package may still be private. Either run `docker login ghcr.io` on the server with a GitHub PAT (`read:packages`), make the GHCR packages public on GitHub, or install with `--from-source`.
3. **`claude` command says "not found" right after server startup:**
   First-boot background setup installs Claude Code into `/data/.local/bin` (~30–60s). Check progress with `hippo-server logs` or wait a minute and retry `docker compose -f /opt/hippo/docker-compose.yml exec hippo-core claude --version`.
4. **Old laptop still goes to sleep when closing the lid:**
   Re-run `install/server.sh --keep-awake` (requires `sudo` to write `/etc/systemd/logind.conf.d/99-hippo-server.conf` and reload `systemd-logind`).
5. **Can't connect from another computer on Wi-Fi:**
   By default Hippo binds to `127.0.0.1` for safety. Re-run with `--bind-ip 0.0.0.0 --public-url http://YOUR-LAN-IP:3773` or set up Cloudflare Tunnel (`--tunnel-token`).
