# Update Prompt Commander to the latest commit of the checked-out branch, rebuild the images, and restart
# only the containers whose image changed (the database and its data stay).
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\update.ps1
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
param(
  [string]$Dir = "C:\prompt-commander"
)
$ErrorActionPreference = "Continue"
function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

Set-Location $Dir
git pull --ff-only
if ($LASTEXITCODE -ne 0) { Fail "git pull" }

$compose = Join-Path $Dir "deploy\standalone\docker-compose.yml"
docker compose -f $compose up -d --build --remove-orphans
if ($LASTEXITCODE -ne 0) { Fail "docker compose up; see: docker compose -f $compose logs" }
# Old image layers from previous builds pile up otherwise
docker image prune -f > $null

& (Join-Path $PSScriptRoot "status.ps1") -Dir $Dir
