# Show container health, the running version, and the admin setup link if no admin exists yet.
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\status.ps1
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
param(
  [string]$Dir = "C:\prompt-commander"
)
$ErrorActionPreference = "Continue"
$compose = Join-Path $Dir "deploy\standalone\docker-compose.yml"
$port = 8787
$envFile = Join-Path $Dir "deploy\standalone\.env"
if (Test-Path $envFile) {
  $line = Get-Content $envFile | Where-Object { $_ -like "PORT=*" } | Select-Object -First 1
  if ($line) { $port = [int]$line.Substring(5) }
}

# Wait up to 2 minutes for the entry container to report healthy
$deadline = (Get-Date).AddMinutes(2)
do {
  $health = docker inspect --format "{{.State.Health.Status}}" prompt-commander-web-1 2> $null
  if ($health -eq "healthy") { break }
  Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)

docker compose -f $compose ps --format "table {{.Service}}\t{{.Status}}"
try {
  $version = Invoke-RestMethod -Uri "http://127.0.0.1:$port/version.json" -TimeoutSec 5
  Write-Host "Running version $($version.version) on port $port"
} catch {
  Write-Host "The site does not answer on port $port yet; see: docker compose -f $compose logs" -ForegroundColor Red
  exit 1
}

$needed = $false
try { $needed = (Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/setup" -TimeoutSec 5).needed } catch { }
$setup = $null
if ($needed) {
  # The api prints a fresh link on every start; the last one is the valid one
  $setup = docker compose -f $compose logs api 2> $null | Select-String -Pattern "/setup\?token=[A-Za-z0-9_-]+" |
    Select-Object -Last 1
}
if ($setup) {
  $path = $setup.Matches[0].Value
  Write-Host ""
  Write-Host "No admin yet. Open this on this PC within 24 hours to create the first admin:"
  Write-Host "  http://127.0.0.1:$port$path"
}
exit 0
