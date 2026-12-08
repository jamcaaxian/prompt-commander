# Update Prompt Commander to the latest main, rebuild, and restart the server.
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\update.ps1
param(
  [string]$Dir = "C:\prompt-commander",
  [switch]$NoRestart
)
$ErrorActionPreference = "Continue"
Set-Location $Dir
git pull --ff-only
if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: git pull" -ForegroundColor Red; exit 1 }
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: npm install" -ForegroundColor Red; exit 1 }
npm run build
if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: build" -ForegroundColor Red; exit 1 }
if (-not $NoRestart) { & (Join-Path $PSScriptRoot "restart.ps1") }
exit 0
