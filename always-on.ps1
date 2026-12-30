# Keeps the shop server running in the background. Use -Stop to stop it.
param([switch]$Stop)
if ($Stop) {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like "*-File*$PSCommandPath*" } |
    ForEach-Object { taskkill /PID $_.ProcessId /T /F }
  exit
}
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force data | Out-Null
while ($true) {
  cmd /c "node --disable-warning=ExperimentalWarning server.js > data\server.log 2>&1"
  Start-Sleep -Seconds 5
}
