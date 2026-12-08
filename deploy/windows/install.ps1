# Prompt Commander - install on a Windows LAN host with Docker Desktop (run in an elevated PowerShell):
#   git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\install.ps1 -Branch develop
# What it does: check Docker, check out the branch, write deploy\standalone\.env with random secrets
# (once; never overwritten), build and start the whole stack (deploy\standalone\docker-compose.yml), open
# the port for the local subnet, and print the one-time admin setup link.
# The v2 server (Node, startup task "PromptCommander") listens on 8787. With -Port 8787 it is stopped and
# removed; with any other port it keeps running next to v3.
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
param(
  [string]$Dir = "C:\prompt-commander",
  [string]$Branch = "main",
  [int]$Port = 8787
)
$ErrorActionPreference = "Continue"
$Repo = "https://github.com/jamcaaxian/prompt-commander.git"

function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }
function RandomBytes($n) {
  $bytes = New-Object byte[] $n
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return ,$bytes
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Fail "docker not found; install Docker Desktop first" }
docker info --format "{{.ServerVersion}}" > $null 2>&1
if ($LASTEXITCODE -ne 0) { Fail "Docker is installed but not running; start Docker Desktop and try again" }

if (-not (Test-Path (Join-Path $Dir ".git"))) {
  git clone $Repo $Dir
  if ($LASTEXITCODE -ne 0) { Fail "git clone" }
}
Set-Location $Dir
git fetch origin $Branch
if ($LASTEXITCODE -ne 0) { Fail "git fetch" }
git checkout $Branch
if ($LASTEXITCODE -ne 0) { Fail "git checkout $Branch" }
git pull --ff-only origin $Branch
if ($LASTEXITCODE -ne 0) { Fail "git pull" }

if ($Port -eq 8787) {
  $oldTask = Get-ScheduledTask -TaskName "PromptCommander" -ErrorAction SilentlyContinue
  if ($oldTask) {
    Stop-ScheduledTask -TaskName "PromptCommander" -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName "PromptCommander" -Confirm:$false
    Write-Host "Removed the v2 startup task 'PromptCommander'"
  }
  Get-CimInstance Win32_Process |
    Where-Object { ($_.Name -eq "node.exe" -and $_.CommandLine -like "*server\main.ts*") -or
                   ($_.Name -eq "cmd.exe" -and $_.CommandLine -like "*run-server.cmd*") } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-NetFirewallRule -DisplayName "Prompt Commander" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

$compose = Join-Path $Dir "deploy\standalone\docker-compose.yml"
$envFile = Join-Path $Dir "deploy\standalone\.env"
if (-not (Test-Path $envFile)) {
  $password = -join ((RandomBytes 16) | ForEach-Object { $_.ToString("x2") })
  $key = [Convert]::ToBase64String((RandomBytes 32))
  @(
    "PORT=$Port",
    "POSTGRES_PASSWORD=$password",
    "SECRETS_KEY=$key"
  ) | Set-Content -Path $envFile -Encoding ascii
  Write-Host "Wrote $envFile (keep it: SECRETS_KEY encrypts the keys entered in the admin console)"
} else {
  Write-Host "Keeping the existing $envFile"
}

docker compose -f $compose up -d --build --remove-orphans
if ($LASTEXITCODE -ne 0) { Fail "docker compose up; see: docker compose -f $compose logs" }

$rule = "Prompt Commander v3 (TCP $Port)"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $Port `
  -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
Write-Host "Firewall: TCP $Port open for the local subnet"

& (Join-Path $PSScriptRoot "status.ps1") -Dir $Dir
