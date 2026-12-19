@echo off
setlocal
cd /d "%~dp0.."
if exist "runtime\python.exe" (
    "runtime\python.exe" -X utf8 -m review.windows %*
    goto :done
)
if /i "%~1"=="install" (
    call uv sync --frozen --no-dev || exit /b 1
    call npm --prefix web ci --no-audit --no-fund || exit /b 1
    call npm --prefix web run build || exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
    call uv sync --frozen --no-dev || exit /b 1
)
".venv\Scripts\python.exe" -X utf8 -m review.windows %*
:done
exit /b %errorlevel%
