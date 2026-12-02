@echo off
setlocal EnableDelayedExpansion

echo ============================================================
echo   MultiLang Compiler Lab — Windows Launcher
echo ============================================================
echo.

REM ── Check Python ────────────────────────────────────────────
python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found on PATH. Install Python 3.10+ from https://python.org
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('python --version 2^>^&1') do echo [OK]    %%v

REM ── Check Node.js ───────────────────────────────────────────
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found on PATH. Install Node.js 18+ from https://nodejs.org
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node --version 2^>^&1') do echo [OK]    Node.js %%v
echo.

REM ── Install backend dependencies ────────────────────────────
echo [1/3] Installing backend Python dependencies...
pip install -r backend\requirements.txt -q
if errorlevel 1 (
    echo [ERROR] pip install failed. Check backend\requirements.txt.
    pause
    exit /b 1
)
echo       Done.

REM ── Install frontend dependencies ───────────────────────────
echo [2/3] Installing frontend Node dependencies...
cd frontend
npm install --silent
if errorlevel 1 (
    echo [ERROR] npm install failed. Check frontend\package.json.
    cd ..
    pause
    exit /b 1
)
cd ..
echo       Done.

REM ── Start backend server ─────────────────────────────────────
echo [3/3] Starting servers...
start "Backend - FastAPI :8000" cmd /k "cd backend && uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload"

REM Small delay so backend starts before frontend opens browser
timeout /t 2 /nobreak >nul

REM ── Start frontend dev server ────────────────────────────────
start "Frontend - Vite :5173" cmd /k "cd frontend && npm run dev"

REM Give Vite a moment to spin up before opening the browser
timeout /t 3 /nobreak >nul

REM ── Open browser ────────────────────────────────────────────
echo.
echo Opening http://127.0.0.1:5173 in your default browser...
start "" "http://127.0.0.1:5173"

echo.
echo ============================================================
echo   Both servers are running. Close their terminal windows
echo   to stop them.
echo ============================================================
endlocal
