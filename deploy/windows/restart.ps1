# Restart the Prompt Commander server (stop the startup task and any server process, then start it again).
$TaskName = "PromptCommander"
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process |
  Where-Object { ($_.Name -eq "node.exe" -and $_.CommandLine -like "*server\main.ts*") -or
                 ($_.Name -eq "cmd.exe" -and $_.CommandLine -like "*run-server.cmd*") } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3
$ok = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "node.exe" -and $_.CommandLine -like "*server\main.ts*" }
if ($ok) { Write-Host "Server running (pid $($ok.ProcessId -join ', '))" } else { Write-Host "Server is NOT running; see logs\server.log" -ForegroundColor Red; exit 1 }
