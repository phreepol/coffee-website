@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0always-on.ps1" -Stop
pause
