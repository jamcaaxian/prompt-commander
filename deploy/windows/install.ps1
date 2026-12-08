# Prompt Commander - install on a Windows LAN host (run in an elevated PowerShell):
#   git clone https://github.com/jamcaaxian/prompt-commander.git C:\prompt-commander
#   powershell -ExecutionPolicy Bypass -File C:\prompt-commander\deploy\windows\install.ps1
# What it does: clone/update the repo, npm install + build, register a startup
# task that keeps the server running (restarts it if it exits), open the port
# in Windows Firewall for the local subnet, and start the server.
param(
  [string]$Dir = "C:\prompt-commander",
  [int]$Port = 8787
)
$ErrorActionPreference = "Continue"
$TaskName = "PromptCommander"
$Repo = "https://github.com/jamcaaxian/prompt-commander.git"

function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Fail "node not found; install Node.js 24 or newer" }
$major = [int]((& node -v).TrimStart("v").Split(".")[0])
if ($major -lt 24) { Fail "Node.js $(& node -v) is too old; need 24 or newer" }

if (-not (Test-Path (Join-Path $Dir ".git"))) {
  git clone $Repo $Dir
  if ($LASTEXITCODE -ne 0) { Fail "git clone" }
}
Set-Location $Dir

& (Join-Path $Dir "deploy\windows\update.ps1") -Dir $Dir -NoRestart
if ($LASTEXITCODE -ne 0) { Fail "update" }

# Wrapper: run the server forever, restart 3 s after it exits, log to logs\server.log
New-Item -ItemType Directory -Force (Join-Path $Dir "logs") | Out-Null
$runner = Join-Path $Dir "logs\run-server.cmd"
$runnerText = @"
@echo off
cd /d "$Dir"
set PORT=$Port
:loop
echo [%date% %time%] starting server >> logs\server.log
"$node" server\main.ts >> logs\server.log 2>&1
echo [%date% %time%] server exited with %errorlevel%, restarting in 3 s >> logs\server.log
timeout /t 3 /nobreak > nul
goto loop
"@
# cmd.exe needs CRLF line endings for goto labels to work reliably
($runnerText -split "\r?\n") -join "`r`n" | Set-Content -Path $runner -Encoding ascii -NoNewline

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$runner`"" -WorkingDirectory $Dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Principal $principal -Force | Out-Null
Write-Host "Startup task '$TaskName' registered"

Get-NetFirewallRule -DisplayName "Prompt Commander" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName "Prompt Commander" -Direction Inbound -Protocol TCP -LocalPort $Port `
  -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
Write-Host "Firewall: TCP $Port open for the local subnet"

& (Join-Path $Dir "deploy\windows\restart.ps1")
