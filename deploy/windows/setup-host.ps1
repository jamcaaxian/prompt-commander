# Prompt Commander - prepare a Windows LAN host (ADR-0010). Run once in an elevated PowerShell:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\setup-host.ps1 -Image C:\wsl-setup\ubuntu-24.04.5-wsl-amd64.wsl
# What it does: import the WSL2 distro "prompt-commander" from the Ubuntu 24.04 WSL image, install Docker Engine in it
# (deploy/wsl/setup.sh), switch WSL to mirrored networking so the LAN reaches the published ports, open TCP 8787
# (prod) and 8790 (test) in both firewalls, and register the startup task "PromptCommanderWSL" that keeps the distro
# running without anyone logged in. Safe to run again.
# Before: install WSL (wsl --install --no-distribution, or the MSI from github.com/microsoft/WSL/releases) and
# download ubuntu-24.04.x-wsl-amd64.wsl (releases.ubuntu.com/noble or a mirror's ubuntu-releases/noble).
# After: install an environment, see docs/DEPLOYMENT.md.
# ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
param(
  [string]$Image = "",
  [string]$Distro = "prompt-commander",
  [string]$Root = "C:\wsl"
)
$ErrorActionPreference = "Continue"
$env:WSL_UTF8 = "1"
function Fail($msg) { Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }
$ports = @(8787, 8790)

$vmp = Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform
if ($vmp.State -ne "Enabled") {
  Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -All -NoRestart | Out-Null
  Fail "enabled VirtualMachinePlatform; restart Windows and run this again"
}
wsl --version > $null 2>&1
if ($LASTEXITCODE -ne 0) { Fail "WSL is not installed; run: wsl --install --no-distribution" }

# Mirrored networking: a port published inside WSL listens on this PC's LAN address too
$wslconfig = Join-Path $env:USERPROFILE ".wslconfig"
$config = ""
if (Test-Path $wslconfig) { $config = Get-Content $wslconfig -Raw }
if ($config -notmatch "(?im)^\s*networkingMode\s*=\s*mirrored") {
  if ($config -match "(?im)^\s*networkingMode\s*=") { Fail "$wslconfig sets another networkingMode; change it to mirrored" }
  if ($config -match "(?im)^\[wsl2\]") {
    $config = $config -replace "(?im)^\[wsl2\][ \t]*$", "[wsl2]`r`nnetworkingMode=mirrored"
  } else {
    $config = $config + "`r`n[wsl2]`r`nnetworkingMode=mirrored`r`n"
  }
  Set-Content -Path $wslconfig -Value $config.Trim() -Encoding ascii
  wsl --shutdown
  Write-Host "Wrote $wslconfig (networkingMode=mirrored)"
}

$distros = @(wsl --list --quiet | ForEach-Object { $_.Trim() })
if ($distros -notcontains $Distro) {
  if (-not $Image -or -not (Test-Path $Image)) { Fail "distro $Distro does not exist; pass -Image <ubuntu-24.04.x-wsl-amd64.wsl>" }
  $target = Join-Path $Root $Distro
  New-Item -ItemType Directory -Force $target | Out-Null
  wsl --import $Distro $target $Image --version 2
  if ($LASTEXITCODE -ne 0) { Fail "wsl --import" }
  Write-Host "Imported $Distro into $target"
}

$setup = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\wsl\setup.sh"))
$setupLinux = (wsl -d $Distro -u root -- wslpath -a $setup.Replace("\", "/")).Trim()
wsl -d $Distro -u root -- bash $setupLinux
if ($LASTEXITCODE -ne 0) { Fail "deploy/wsl/setup.sh" }
# Restart the distro so systemd (set in /etc/wsl.conf) starts Docker
wsl --terminate $Distro | Out-Null

# Windows firewall and the Hyper-V firewall in front of WSL: LAN may reach prod and test
$rule = "Prompt Commander (WSL)"
Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $ports `
  -Action Allow -Profile Any -RemoteAddress LocalSubnet | Out-Null
$wslCreator = "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}"
Get-NetFirewallHyperVRule -Name "PromptCommanderWSL" -ErrorAction SilentlyContinue | Remove-NetFirewallHyperVRule
New-NetFirewallHyperVRule -Name "PromptCommanderWSL" -DisplayName $rule -Direction Inbound -VMCreatorId $wslCreator `
  -Protocol TCP -LocalPorts $ports -Action Allow | Out-Null
Write-Host "Firewall: TCP $($ports -join ', ') open for the LAN"

# Startup task: a process attached to the distro keeps it (and Docker in it) running; S4U needs no stored password
$task = "PromptCommanderWSL"
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wsl.exe" -Argument "-d $Distro --exec /bin/sleep infinity"
$trigger = New-ScheduledTaskTrigger -AtStartup
# USERDOMAIN is WORKGROUP in SSH sessions; the token's own name is always resolvable
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
try {
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Force -ErrorAction Stop | Out-Null
  Start-ScheduledTask -TaskName $task -ErrorAction Stop
} catch { Fail "startup task: $($_.Exception.Message)" }
Write-Host "Startup task '$task' registered and started (runs as $user)"

$deadline = (Get-Date).AddMinutes(2)
do {
  $version = wsl -d $Distro -u root -- docker info --format "{{.ServerVersion}}" 2> $null
  if ($LASTEXITCODE -eq 0 -and $version) { break }
  Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)
if (-not $version) { Fail "Docker does not answer in $Distro; see: wsl -d $Distro -- systemctl status docker" }
Write-Host "Docker $version is running in $Distro. Next: install an environment (docs/DEPLOYMENT.md)."
