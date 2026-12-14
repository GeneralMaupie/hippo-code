# Installs the Hippo Code client CLI wrapper (default) or launches and links
# a Docker worker compute node on Windows (PowerShell 5.1+).
[CmdletBinding()]
param(
  [string] $Server = $env:HIPPO_SERVER_URL,
  [string] $Pair = "",
  [switch] $LinkLocal,
  [switch] $Worker,
  [string] $PairingCode = "",
  [string] $WorkerImage = $(if ($env:HIPPO_WORKER_IMAGE) { $env:HIPPO_WORKER_IMAGE } else { "ghcr.io/generalmaupie/hippo-worker:latest" }),
  [string] $WorkerName = "",
  [int] $WorkerPort = 3774,
  [string] $WorkerBindIp = "127.0.0.1",
  [string] $BinDir = $(Join-Path $env:LOCALAPPDATA "HippoCode\bin"),
  [switch] $DryRun,
  [switch] $Yes,
  [switch] $Help
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if ($Help) {
  @"
Usage: install/host.ps1 [options]

Client mode (default):
  -Server <url>          Hippo Code server PUBLIC_URL (for example https://hippo.example.com)
  -Pair <token>          Optional pairing token to store/pair immediately
  -LinkLocal             Link an existing local t3 environment to -Server
  -BinDir <dir>          Install directory (default: %LOCALAPPDATA%\HippoCode\bin)

Worker mode:
  -Worker                Launch a hippo-worker Docker container and link it as a compute node
  -Server <url>          Hippo Code control-plane URL
  -PairingCode <code>    Pairing code minted from hippo-server pair
  -WorkerImage <image>   Worker Docker image (default: ghcr.io/generalmaupie/hippo-worker:latest)
  -WorkerName <name>     Container name (default: hippo-worker-<computername>)
  -WorkerPort <port>     Host port mapped to worker 3773 (default: 3774)
  -WorkerBindIp <ip>     Host bind IP for worker port (default: 127.0.0.1)

General:
  -DryRun                Print planned actions without changing files or containers
  -Yes                   Non-interactive mode
  -Help                  Show this help message
"@
  exit 0
}

function Write-Log([string] $Message) {
  Write-Host "[hippo-host] $Message"
}

function Fail([string] $Message) {
  Write-Error "[hippo-host] ERROR: $Message"
  exit 1
}

if (-not $Server) {
  if (-not $DryRun -and -not $Yes) {
    $Server = Read-Host "Enter Hippo Code server URL (e.g. https://hippo.example.com)"
  }
}
if (-not $Server) {
  Fail "Server URL is required. Pass -Server <url>."
}
$Server = $Server.TrimEnd("/")
if ($Server -notmatch '^https?://') {
  Fail "Server URL must start with http:// or https:// (got: $Server)"
}

if ($Worker) {
  if (-not $PairingCode) {
    Fail "Worker mode requires -PairingCode <code>."
  }
  if (-not $WorkerName) {
    $sanitizedHost = ($env:COMPUTERNAME -replace '[^A-Za-z0-9_-]', '-').Trim('-').ToLowerInvariant()
    if (-not $sanitizedHost) { $sanitizedHost = "local" }
    $WorkerName = "hippo-worker-$sanitizedHost"
  }
  $workerVolume = "${WorkerName}_data"

  if ($DryRun) {
    Write-Log "[dry-run] Mode: worker"
    Write-Log "[dry-run] Control plane: $Server"
    Write-Log "[dry-run] Worker image:  $WorkerImage"
    Write-Log "[dry-run] Container:     $WorkerName (${WorkerBindIp}:${WorkerPort} -> 3773, volume ${workerVolume}:/data)"
    Write-Log "[dry-run] Would pull $WorkerImage, launch container with HIPPO_WORKER_BOOTSTRAP_SECRET, wait for /api/health, and run hippo environment link."
    exit 0
  }

  $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
  if (-not $dockerCmd) {
    Fail "Docker is required for worker mode."
  }
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    Fail "Docker daemon is not running."
  }

  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $bootstrapSecret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""

  Write-Log "Pulling worker image $WorkerImage..."
  & docker pull $WorkerImage
  if ($LASTEXITCODE -ne 0) { Fail "Failed to pull $WorkerImage" }

  & docker inspect $WorkerName *> $null
  if ($LASTEXITCODE -eq 0) {
    Write-Log "Replacing existing container $WorkerName..."
    & docker rm -f $WorkerName | Out-Null
  }

  Write-Log "Starting worker container $WorkerName..."
  & docker run -d `
    --name $WorkerName `
    --restart unless-stopped `
    -p "${WorkerBindIp}:${WorkerPort}:3773" `
    -v "${workerVolume}:/data" `
    -e "T3CODE_HOST=0.0.0.0" `
    -e "T3CODE_PORT=3773" `
    -e "T3CODE_TELEMETRY_ENABLED=false" `
    -e "HIPPO_WORKER_MODE=true" `
    -e "HIPPO_WORKER_NAME=$WorkerName" `
    -e "HIPPO_CONTROL_PLANE_URL=$Server" `
    -e "HIPPO_CONTROL_PLANE_PAIRING_CODE=$PairingCode" `
    -e "HIPPO_WORKER_BOOTSTRAP_SECRET=$bootstrapSecret" `
    $WorkerImage | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "Failed to start worker container $WorkerName" }

  Write-Log "Waiting for worker health on http://127.0.0.1:${WorkerPort}/api/health..."
  $ready = $false
  for ($i = 0; $i -lt 45; $i++) {
    try {
      $resp = Invoke-WebRequest -Uri "http://127.0.0.1:${WorkerPort}/api/health" -UseBasicParsing -TimeoutSec 3
      if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300) {
        $ready = $true
        break
      }
    } catch {
      try {
        $resp2 = Invoke-WebRequest -Uri "http://127.0.0.1:${WorkerPort}/.well-known/t3/environment" -UseBasicParsing -TimeoutSec 3
        if ($resp2.StatusCode -ge 200 -and $resp2.StatusCode -lt 300) {
          $ready = $true
          break
        }
      } catch {}
    }
    Start-Sleep -Seconds 2
  }
  if (-not $ready) {
    Fail "Worker container $WorkerName did not become ready. Check: docker logs $WorkerName"
  }

  Write-Log "Registering worker $WorkerName as linked compute node for $Server..."
  $existing = (& docker exec $WorkerName hippo environment list --json 2>$null) -join "`n"
  if ($existing -notmatch [regex]::Escape($Server)) {
    & docker exec $WorkerName hippo environment link $Server --pairing-code $PairingCode --access auto
    if ($LASTEXITCODE -ne 0) { Fail "Failed to register worker with $Server" }
  }

  Write-Log "Worker $WorkerName is running and linked to $Server."
  exit 0
}

# Client mode (default).
$appRoot = Split-Path -Parent $BinDir
$configPath = Join-Path $appRoot "client.json"
$psWrapper = Join-Path $BinDir "hippo.ps1"
$cmdShim = Join-Path $BinDir "hippo.cmd"

if ($DryRun) {
  Write-Log "[dry-run] Mode: client"
  Write-Log "[dry-run] Server URL:  $Server"
  Write-Log "[dry-run] Config file: $configPath"
  Write-Log "[dry-run] Wrapper bin: $cmdShim"
  if ($Pair) { Write-Log "[dry-run] Would store pairing token and print $Server/pair#token=<redacted>" }
  if ($LinkLocal) { Write-Log "[dry-run] Would link local t3 environment to $Server if installed." }
  exit 0
}

New-Item -ItemType Directory -Force -Path $appRoot, $BinDir | Out-Null
$configObj = @{
  serverUrl = $Server
  pairingToken = $Pair
}
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllText($configPath, ($configObj | ConvertTo-Json -Depth 4), $utf8NoBom)

$wrapperScript = @'
param(
  [Parameter(Position = 0)] [string] $Command = "open",
  [Parameter(ValueFromRemainingArguments = $true)] [string[]] $Rest
)
$ErrorActionPreference = "Stop"
$appRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$configPath = Join-Path $appRoot "client.json"
$cfg = if (Test-Path $configPath) { Get-Content $configPath -Raw | ConvertFrom-Json } else { [pscustomobject]@{ serverUrl = ""; pairingToken = "" } }
$serverUrl = if ($cfg.serverUrl) { $cfg.serverUrl.TrimEnd("/") } else { "" }
$pairingToken = if ($cfg.pairingToken) { $cfg.pairingToken } else { "" }

function Require-Server {
  if (-not $serverUrl) {
    Write-Error "hippo: no server configured. Run: hippo server <url>"
    exit 1
  }
}

switch ($Command) {
  "open" {
    Require-Server
    $target = if ($pairingToken) { "$serverUrl/pair#token=$pairingToken" } else { $serverUrl }
    Start-Process $target
  }
  "pair" {
    Require-Server
    $tok = if ($Rest.Count -gt 0) { $Rest[0] } else { $pairingToken }
    $target = if ($tok) { "$serverUrl/pair#token=$tok" } else { "$serverUrl/pair" }
    Write-Output $target
    Start-Process $target
  }
  { $_ -in "status", "health" } {
    Require-Server
    try {
      (Invoke-WebRequest -Uri "$serverUrl/api/health" -UseBasicParsing -TimeoutSec 10).Content
    } catch {
      (Invoke-WebRequest -Uri "$serverUrl/.well-known/t3/environment" -UseBasicParsing -TimeoutSec 10).Content
    }
  }
  "server" {
    if ($Rest.Count -eq 0) {
      Write-Output $(if ($serverUrl) { $serverUrl } else { "<unset>" })
    } else {
      $next = $Rest[0].TrimEnd("/")
      $utf8NoBom = New-Object System.Text.UTF8Encoding $false
      [System.IO.File]::WriteAllText($configPath, (@{ serverUrl = $next; pairingToken = $pairingToken } | ConvertTo-Json -Depth 4), $utf8NoBom)
      Write-Output "Configured server: $next"
    }
  }
  "api" {
    Require-Server
    if ($Rest.Count -lt 1) {
      Write-Error "Usage: hippo api <path>"
      exit 2
    }
    $path = $Rest[0]
    (Invoke-WebRequest -Uri "$serverUrl$path" -UseBasicParsing -TimeoutSec 30).Content
  }
  "link-local" {
    Require-Server
    $t3Cmd = Get-Command t3 -ErrorAction SilentlyContinue
    if ($t3Cmd) {
      & $t3Cmd.Source environment link $serverUrl @Rest
    } else {
      Write-Error "hippo: local 't3' CLI not found; pass -Worker to install/host.ps1 to link a Docker worker."
      exit 1
    }
  }
  "env" {
    Write-Output "HIPPO_SERVER_URL=$serverUrl"
    Write-Output "CONFIG_FILE=$configPath"
  }
  { $_ -in "help", "--help", "-h" } {
    @"
Usage: hippo <command> [args]

Commands:
  open                 Open the configured Hippo Code server in your browser
  pair [token]         Open/print pairing URL for the configured server
  status | health      Query server health endpoint
  server [url]         Show or update the configured server URL
  api <path>           Send a GET request to the server
  link-local [args]    Link local t3 environment to the remote server
  env                  Print current client configuration
"@
  }
  default {
    Write-Error "hippo: unknown command '$Command'. Run 'hippo help'."
    exit 2
  }
}
'@
[System.IO.File]::WriteAllText($psWrapper, $wrapperScript, $utf8NoBom)
[System.IO.File]::WriteAllText(
  $cmdShim,
  "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0hippo.ps1`" %*`r`n",
  $utf8NoBom
)

# Add BinDir to User PATH cleanly if absent.
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$pathParts = @()
if ($userPath) { $pathParts = $userPath -split ";" | Where-Object { $_ -ne "" } }
$normalizedBin = $BinDir.TrimEnd("\")
$alreadyOnUserPath = $pathParts | Where-Object { $_.TrimEnd("\") -ieq $normalizedBin }
if (-not $alreadyOnUserPath) {
  $newUserPath = (@($pathParts) + @($BinDir)) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
}
if (($env:Path -split ";" | ForEach-Object { $_.TrimEnd("\") }) -notcontains $normalizedBin) {
  $env:Path = "$env:Path;$BinDir"
}

if ($Pair) {
  Write-Log "Pairing link ready: $Server/pair#token=$Pair"
}

if ($LinkLocal) {
  $t3Cmd = Get-Command t3 -ErrorAction SilentlyContinue
  if ($t3Cmd) {
    if ($Pair) {
      & $t3Cmd.Source environment link $Server --pairing-code $Pair --access auto
    } else {
      Write-Warning "-LinkLocal requires -Pair <pairing-code> when linking automatically."
    }
  } else {
    Write-Warning "Local 't3' CLI not found on PATH; skipping -LinkLocal."
  }
}

Write-Log "Installed hippo client wrapper at $cmdShim"
Write-Log "Run 'hippo status' or 'hippo open' to connect to $Server."
