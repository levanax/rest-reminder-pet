@echo off
setlocal
cd /d "%~dp0.."
echo.
echo Rest Reminder Pet - Demo Preview
echo   1) After ~1s: reminder scene on all monitors
echo   2) Stay still ~30s continuously to succeed; any input resets idle timer
echo   Tray dismiss to end; Ctrl+C to exit
echo.
set REST_REMINDER_DEMO=1
call npm run tauri -- dev
endlocal
