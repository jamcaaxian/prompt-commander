# Restart all Prompt Commander containers (data stays).
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\restart.ps1
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
param(
  [string]$Dir = "C:\prompt-commander"
)
$ErrorActionPreference = "Continue"
$compose = Join-Path $Dir "deploy\standalone\docker-compose.yml"
docker compose -f $compose restart
if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: docker compose restart" -ForegroundColor Red; exit 1 }
Start-Sleep -Seconds 10
& (Join-Path $PSScriptRoot "status.ps1") -Dir $Dir
