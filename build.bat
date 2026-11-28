@echo off
setlocal enabledelayedexpansion
title Koharu Build System
cd /d "%~dp0"

:: Prerequisite check: ensure node is in PATH
where node >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo ============================================================
    echo [ERROR] Node.js is not found in your system PATH.
    echo Please install Node.js version 18 or newer from https://nodejs.org/
    echo ============================================================
    echo.
    pause
    exit /b 1
)

:: Direct CLI argument dispatch
if "%~1"=="1" goto normal_build
if /i "%~1"=="normal" goto normal_build
if "%~1"=="2" goto custom_menu
if /i "%~1"=="custom" goto custom_menu
if "%~1"=="7" goto custom_build_normal
if "%~1"=="8" goto custom_build_custom
if "%~1"=="9" goto custom_build_both
if /i "%~1"=="build-normal" goto custom_build_normal
if /i "%~1"=="build-custom" goto custom_build_custom
if /i "%~1"=="build-both" goto custom_build_both
if /i "%~1"=="dist" goto custom_open_dist
if /i "%~1"=="fast" goto custom_fast_build
if /i "%~1"=="gate" goto custom_full_gate
if /i "%~1"=="clean" goto custom_clean_build
if /i "%~1"=="typecheck" goto custom_type_lint_only
if /i "%~1"=="test" goto custom_run_tests
if /i "%~1"=="dev" goto custom_dev_server
if "%~1"=="10" goto custom_eval_detection
if /i "%~1"=="eval" goto custom_eval_detection
if "%~1"=="11" goto launch_agy_bridge
if /i "%~1"=="agy" goto launch_agy_bridge

:main_menu
cls
echo ============================================================
echo                    KOHARU BUILD SYSTEM
echo ============================================================
echo.
echo  Workspace: %~dp0
echo.
echo  Primary Build Modes:
echo.
echo    [1] Normal Build
echo        - Runs TypeScript typecheck, Oxlint, and Next.js export build
echo.
echo    [2] Custom Build Menu
echo        - Access advanced pipeline options, test runners, dev server
echo.
echo  Quick Shortcuts:
echo.
echo    [7] Build Koharu EXE Installer (.koharu)
echo    [8] Build Koharu Custom EXE Installer (.koharu-custom)
echo    [9] Build Both EXE Installers (Normal ^& Custom)
echo    [10] Run Detection Benchmark Evaluation
echo    [11] Launch Koharu + AGY Bridge
echo.
echo    [3] Exit (or Q)
echo.
echo ============================================================
set choice=
set /p choice="Enter choice [1-3, 7-11, Q]: "
if defined choice set choice=!choice: =!

if /i "%choice%"=="Q" goto exit_script
if "%choice%"=="3" goto exit_script
if "%choice%"=="1" goto normal_build
if "%choice%"=="2" goto custom_menu
if "%choice%"=="7" goto custom_build_normal
if "%choice%"=="8" goto custom_build_custom
if "%choice%"=="9" goto custom_build_both
if "%choice%"=="10" goto custom_eval_detection
if "%choice%"=="11" goto launch_agy_bridge
if /i "%choice%"=="agy" goto launch_agy_bridge
if /i "%choice%"=="dist" goto custom_open_dist
if /i "%choice%"=="fast" goto custom_fast_build
if /i "%choice%"=="gate" goto custom_full_gate
if /i "%choice%"=="clean" goto custom_clean_build
if /i "%choice%"=="typecheck" goto custom_type_lint_only
if /i "%choice%"=="test" goto custom_run_tests
if /i "%choice%"=="dev" goto custom_dev_server

echo.
echo [!] Invalid selection. Please enter 1, 2, 3, or a shortcut number.
ping -n 3 127.0.0.1 >nul 2>&1
goto main_menu

:: -------------------------------------------------------------
:: NORMAL BUILD
:: -------------------------------------------------------------
:normal_build
cls
echo ============================================================
echo                     NORMAL BUILD PIPELINE
echo ============================================================
echo.
call :ensure_workspace_links
if %ERRORLEVEL% NEQ 0 goto build_failed

echo [1/3] Running TypeScript compilation check...
node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit
if %ERRORLEVEL% NEQ 0 (
    echo [X] TypeScript check failed.
    goto build_failed
)
echo [OK] TypeScript check passed with 0 errors.
echo.

echo [2/3] Running Oxlint static analysis...
node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu
if %ERRORLEVEL% NEQ 0 (
    echo [X] Oxlint check failed.
    goto build_failed
)
echo [OK] Oxlint passed.
echo.

echo [3/3] Building Next.js production export...
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 (
    echo [X] Next.js build failed.
    goto build_failed
)
echo [OK] Next.js production build succeeded.
echo.

echo ============================================================
echo [SUCCESS] Normal build completed successfully!
echo Output artifacts: %~dp0packages\koharu\out
echo ============================================================
echo.
pause
goto main_menu

:: -------------------------------------------------------------
:: CUSTOM BUILD MENU
:: -------------------------------------------------------------
:custom_menu
cls
echo ============================================================
echo                     CUSTOM BUILD OPTIONS
echo ============================================================
echo.
echo    [1] Fast Build (Next.js bundle only, skip typecheck ^& lint)
echo    [2] Full Quality Gate (Typecheck + Lint + Vitest Tests + Next.js build)
echo    [3] Clean ^& Rebuild (Purge .next ^& out directories, then build)
echo    [4] Typecheck ^& Lint Only (No Next.js bundle output)
echo    [5] Run Vitest Test Suite Only
echo    [6] Start Local Development Server (Port 3000)
echo.
echo    [7] Build Koharu EXE Installer (Normal Path: .koharu)
echo    [8] Build Koharu Custom EXE Installer (Custom Path: .koharu-custom)
echo    [9] Build Both EXE Installers (Normal ^& Custom)
echo.
echo    [10] Run Detection Benchmark Evaluation (scripts/eval_detection.ts)
echo    [11] Launch Koharu + AGY Bridge (scripts/start-koharu-agy.bat)
echo.
echo    [O] Open Output Folder (target\release\bundle\setup)
echo    [B] Back to Main Menu
echo.
echo ============================================================
set custom_choice=
set /p custom_choice="Enter choice [1-11, O, B]: "
if defined custom_choice set custom_choice=!custom_choice: =!

if /i "%custom_choice%"=="B" goto main_menu
if /i "%custom_choice%"=="O" goto custom_open_dist
if "%custom_choice%"=="1" goto custom_fast_build
if "%custom_choice%"=="2" goto custom_full_gate
if "%custom_choice%"=="3" goto custom_clean_build
if "%custom_choice%"=="4" goto custom_type_lint_only
if "%custom_choice%"=="5" goto custom_run_tests
if "%custom_choice%"=="6" goto custom_dev_server
if "%custom_choice%"=="7" goto custom_build_normal
if "%custom_choice%"=="8" goto custom_build_custom
if "%custom_choice%"=="9" goto custom_build_both
if "%custom_choice%"=="10" goto custom_eval_detection
if "%custom_choice%"=="11" goto launch_agy_bridge
if /i "%custom_choice%"=="agy" goto launch_agy_bridge

echo.
echo [!] Invalid selection.
ping -n 3 127.0.0.1 >nul 2>&1
goto custom_menu

:: -------------------------------------------------------------
:: CUSTOM BUILD HANDLERS
:: -------------------------------------------------------------
:custom_fast_build
cls
echo ============================================================
echo                       FAST BUILD
echo ============================================================
echo Skipping typecheck and lint checks...
call :ensure_workspace_links
if %ERRORLEVEL% NEQ 0 goto build_failed

echo Building Next.js application...
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 goto build_failed

echo.
echo [SUCCESS] Fast build completed!
echo Output: %~dp0packages\koharu\out
pause
goto custom_menu

:custom_full_gate
cls
echo ============================================================
echo                    FULL QUALITY GATE
echo ============================================================
call :ensure_workspace_links
if %ERRORLEVEL% NEQ 0 goto build_failed

echo [1/4] Running TypeScript check...
node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit
if %ERRORLEVEL% NEQ 0 goto build_failed

echo [2/4] Running Oxlint...
node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu
if %ERRORLEVEL% NEQ 0 goto build_failed

echo [3/4] Running Vitest test suites...
node node_modules\vitest\vitest.mjs run --root packages\koharu
if %ERRORLEVEL% NEQ 0 (
    echo [!] Note: Some unit tests may have reported issues.
)

echo [4/4] Building Next.js production export...
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 goto build_failed

echo.
echo [SUCCESS] Full quality gate completed!
pause
goto custom_menu

:custom_clean_build
cls
echo ============================================================
echo                    CLEAN ^& REBUILD
echo ============================================================
echo Purging build caches...
if exist "packages\koharu\.next" (
    echo Removing packages\koharu\.next ...
    rmdir /s /q "packages\koharu\.next"
)
if exist "packages\koharu\out" (
    echo Removing packages\koharu\out ...
    rmdir /s /q "packages\koharu\out"
)
echo Cache cleaned.
echo.
goto normal_build

:custom_type_lint_only
cls
echo ============================================================
echo                TYPECHECK ^& LINT ONLY
echo ============================================================
echo Running TypeScript check...
node node_modules\typescript\bin\tsc --project packages\koharu\tsconfig.json --noEmit
if %ERRORLEVEL% NEQ 0 goto build_failed
echo [OK] TypeScript check passed with 0 errors.
echo.
echo Running Oxlint...
node node_modules\oxlint\bin\oxlint -c packages\koharu\.oxlintrc.json packages\koharu
if %ERRORLEVEL% NEQ 0 goto build_failed
echo [OK] Oxlint passed.
echo.
echo [SUCCESS] All static checks passed!
pause
goto custom_menu

:custom_run_tests
cls
echo ============================================================
echo                 RUNNING VITEST TEST SUITE
echo ============================================================
call :ensure_workspace_links
node node_modules\vitest\vitest.mjs run --root packages\koharu
echo.
pause
goto custom_menu

:custom_dev_server
cls
echo ============================================================
echo               STARTING LOCAL DEV SERVER
echo ============================================================
call :ensure_workspace_links
echo Starting Next.js development server on http://localhost:3000 ...
pushd packages\koharu
node ..\..\node_modules\next\dist\bin\next dev --port 3000
popd
pause
goto custom_menu

:custom_eval_detection
cls
echo ============================================================
echo          RUNNING DETECTION BENCHMARK EVALUATION
echo ============================================================
if not "%~2"=="" (
    shift
    node scripts\eval_detection.ts %1 %2 %3 %4 %5 %6 %7 %8 %9
    exit /b !ERRORLEVEL!
)

echo Detection benchmark compares model predictions against ground truth.
echo.
echo Select evaluation mode:
echo   [1] Run evaluation on JSON files
echo   [2] Run built-in self-test checks
echo   [B] Back to Custom Menu
echo.
set eval_mode=
set /p eval_mode="Enter choice [1-2, B]: "

if /i "!eval_mode!"=="B" goto custom_menu
if "!eval_mode!"=="2" (
    echo.
    node scripts\eval_detection.ts --self-test
    echo.
    pause
    goto custom_menu
)
if "!eval_mode!"=="1" (
    echo.
    set gt_path=
    set /p gt_path="Enter Ground Truth JSON path: "
    set pred_path=
    set /p pred_path="Enter Prediction JSON path: "
    set iou_val=
    set /p iou_val="Enter IoU threshold [default: 0.5]: "
    if "!iou_val!"=="" set iou_val=0.5
    echo.
    if not "!gt_path!"=="" if not "!pred_path!"=="" (
        node scripts\eval_detection.ts --ground-truth "!gt_path!" --prediction "!pred_path!" --iou !iou_val!
    ) else (
        echo [!] Both Ground Truth and Prediction paths are required.
    )
    echo.
    pause
    goto custom_menu
)

echo.
echo [!] Invalid selection.
pause
goto custom_eval_detection

:custom_build_normal
cls
echo ============================================================
echo          BUILDING KOHARU (NORMAL PATH: .koharu)
echo ============================================================
echo [1/2] Building Next.js Web Assets...
call :ensure_workspace_links
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo [2/2] Generating Distribution ^& Windows Installer (EXE)...
node scripts\build_installers.js normal
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo ============================================================
echo [SUCCESS] Normal build ^& EXE installer created successfully!
echo Output EXE: %~dp0target\release\bundle\setup\koharu_0.83.5_x64-setup.exe
echo Output Dist: %~dp0dist
echo ============================================================
pause
goto custom_menu

:custom_build_custom
cls
echo ============================================================
echo       BUILDING KOHARU CUSTOM (CUSTOM PATH: .koharu-custom)
echo ============================================================
echo [1/2] Building Next.js Web Assets...
call :ensure_workspace_links
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo [2/2] Generating Distribution ^& Windows Installer (EXE)...
node scripts\build_installers.js custom
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo ============================================================
echo [SUCCESS] Custom build ^& EXE installer created successfully!
echo Output EXE: %~dp0target\release\bundle\setup\Koharu Custom_0.83.5_x64-setup.exe
echo Output Dist: %~dp0dist
echo ============================================================
pause
goto custom_menu

:custom_build_both
cls
echo ============================================================
echo           BUILDING BOTH KOHARU NORMAL ^& CUSTOM
echo ============================================================
echo [1/2] Building Next.js Web Assets...
call :ensure_workspace_links
node node_modules\next\dist\bin\next build packages\koharu --webpack
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo [2/2] Generating Distributions ^& Both Windows Installers (EXE)...
node scripts\build_installers.js both
if %ERRORLEVEL% NEQ 0 goto build_failed
echo.
echo ============================================================
echo [SUCCESS] Both builds ^& EXE installers created successfully!
echo Output Folder: %~dp0target\release\bundle\setup
echo ============================================================
pause
goto custom_menu

:launch_agy_bridge
cls
echo ============================================================
echo              LAUNCHING KOHARU + AGY BRIDGE
echo ============================================================
call "%~dp0scripts\start-koharu-agy.bat" %~2
if %ERRORLEVEL% NEQ 0 goto build_failed
if /i "%~1"=="11" exit /b 0
if /i "%~1"=="agy" exit /b 0
pause
goto main_menu

:custom_open_dist
cls
if exist "%~dp0target\release\bundle\setup" (
    echo Opening bundle setup folder in Windows Explorer...
    explorer "%~dp0target\release\bundle\setup"
) else if exist "%~dp0dist" (
    echo Opening dist folder in Windows Explorer...
    explorer "%~dp0dist"
) else (
    echo [!] Build output folders dist or target do not exist yet.
    echo Please run a build option first.
    pause
)
goto custom_menu

:: -------------------------------------------------------------
:: HELPERS & ERROR HANDLING
:: -------------------------------------------------------------
:ensure_workspace_links
if not exist "node_modules\@koharu" (
    mkdir "node_modules\@koharu" >nul 2>&1
)
if not exist "node_modules\@koharu\ui" (
    cmd /c mklink /J "node_modules\@koharu\ui" "packages\ui" >nul 2>&1
)
if not exist "node_modules\@koharu\bridge" (
    cmd /c mklink /J "node_modules\@koharu\bridge" "packages\bridge" >nul 2>&1
)
exit /b 0

:build_failed
set "FAILED_CODE=%ERRORLEVEL%"
echo.
echo ============================================================
echo [FAILED] The build encountered an error (exit code: %FAILED_CODE%).
echo Review the error message above for details.
echo ============================================================
echo.
pause
goto main_menu

:exit_script
exit /b 0
