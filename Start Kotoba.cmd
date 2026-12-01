@echo off
rem Kotoba V2 - double-click to start. Opens http://localhost:8765 in your browser.
rem Keep this window open while you study; close it to stop.
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
if not exist ".venv\Scripts\python.exe" (
  echo First run: setting up Python packages ^(one time, about 1 minute^)...
  python -m venv .venv || goto :fail
  ".venv\Scripts\python" -m pip install --quiet --disable-pip-version-check -r app\requirements.txt || goto :fail
)
".venv\Scripts\python" -W ignore app\server.py
goto :eof
:fail
echo.
echo Setup failed. Is Python 3.11+ installed?
pause
