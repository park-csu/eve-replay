@echo off
setlocal
cd /d "%~dp0.."
call uv sync --locked || exit /b 1
".venv\Scripts\ruff.exe" check review tests scripts obs\tests || exit /b 1
".venv\Scripts\python.exe" -X utf8 -m pytest -q || exit /b 1
call npm --prefix web ci --no-audit --no-fund || exit /b 1
call npm --prefix web test || exit /b 1
call npm --prefix web run build -- --outDir "%CD%\dist\check-web" || exit /b 1
if not defined EVE_OBS_BIN set "EVE_OBS_BIN=%ProgramFiles%\obs-studio\bin\64bit"
if not exist "%EVE_OBS_BIN%\obs.dll" (
    echo Set EVE_OBS_BIN to the OBS Studio 33 x64 bin\64bit folder.
    exit /b 1
)
set "PATH=%EVE_OBS_BIN%;%PATH%"
cd obs
cmake --preset windows-x64 || exit /b 1
cmake --build --preset windows-x64 --parallel || exit /b 1
ctest --test-dir build_x64 -C RelWithDebInfo --output-on-failure || exit /b 1
"..\.venv\Scripts\python.exe" -X utf8 tests\load-windows.py build_x64\RelWithDebInfo\obs-fightrecorder.dll || exit /b 1
"..\.venv\Scripts\python.exe" -X utf8 tests\concat.py build_x64\RelWithDebInfo\fightrecorder-concat-test.exe || exit /b 1
