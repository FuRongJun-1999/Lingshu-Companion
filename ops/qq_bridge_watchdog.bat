@echo off
rem Lingshu Companion - watchdog entry (scheduled task, every 3 min).
rem All logic lives in qq_bridge_watchdog.ps1; this file is only a thin entry so the
rem task can call something with no argument quoting. Keep it ASCII-only:
rem cmd reads .bat as GBK and Chinese comments break parsing.
setlocal
set STATE=%TEMP%\qq_wd_state.txt
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0qq_bridge_watchdog.ps1" > "%STATE%" 2>nul
exit /b 0
