@echo off
setlocal
rem Windows PowerShell must not load the modules of PowerShell 7 when started from it
set "PSModulePath="
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set "CODE=%ERRORLEVEL%"
rem Wait for a key only after a double click (the parent of this cmd.exe is Explorer): a script would hang here
powershell -NoProfile -Command "$cmd = ([wmi]('Win32_Process.Handle=' + $PID)).ParentProcessId; $by = ([wmi]('Win32_Process.Handle=' + $cmd)).ParentProcessId; exit [int]((Get-Process -Id $by).Name -eq 'explorer')" 2>nul
if errorlevel 1 (
  echo.
  pause
)
exit /b %CODE%
