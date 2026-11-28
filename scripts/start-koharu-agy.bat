@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0.."

set "BRIDGE_PORT=%KOHARU_AGY_BRIDGE_PORT%"
if "%BRIDGE_PORT%"=="" set "BRIDGE_PORT=17420"
set "BRIDGE_HEALTH=http://127.0.0.1:%BRIDGE_PORT%/health"

where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Node.js is not found in PATH.
    exit /b 1
)

if /i "%~1"=="--dev" (
    powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri '%BRIDGE_HEALTH%' -TimeoutSec 2; if ($r.ok) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
    if %ERRORLEVEL% NEQ 0 (
        echo Starting Koharu AGY Bridge on 127.0.0.1:%BRIDGE_PORT%...
        start "Koharu AGY Bridge" /min cmd /c "node ""%~dp0agy-bridge\server.mjs"""
    ) else (
        echo Koharu AGY Bridge already running on 127.0.0.1:%BRIDGE_PORT%.
    )

    set /a ATTEMPTS=0
    :wait_health
    set /a ATTEMPTS+=1
    powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri '%BRIDGE_HEALTH%' -TimeoutSec 1; if ($r.ok) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
    if %ERRORLEVEL% EQU 0 goto bridge_ready
    if %ATTEMPTS% GEQ 20 (
        echo [ERROR] AGY Bridge did not become ready at %BRIDGE_HEALTH%.
        exit /b 1
    )
    ping -n 2 127.0.0.1 >nul 2>&1
    goto wait_health

    :bridge_ready
    echo [OK] AGY Bridge healthy at %BRIDGE_HEALTH%.
    echo Launching Next.js dev server on http://localhost:3000 ...
    pushd packages\koharu
    node ..\..\node_modules\next\dist\bin\next dev --port 3000
    popd
    exit /b %ERRORLEVEL%
)

if exist "target\release\koharu.exe" (
    echo Launching integrated target\release\koharu.exe ...
    start "" "target\release\koharu.exe"
    exit /b 0
)

echo [INFO] target\release\koharu.exe not found.
echo        Run node scripts\create_patched_exe.js or use --dev for Next.js UI.
exit /b 0
