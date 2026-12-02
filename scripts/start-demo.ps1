#Requires -Version 5.1
<#
.SYNOPSIS
    Installs dependencies and starts the MultiLang Compiler Lab dev servers.
.DESCRIPTION
    1. Installs Python backend deps (pip)
    2. Installs Node.js frontend deps (npm)
    3. Starts FastAPI backend on port 8000 in a new PowerShell window
    4. Starts Vite frontend on port 5173 in a new PowerShell window
#>

$root = Split-Path -Parent $PSScriptRoot

Write-Host ""
Write-Host "MultiLang Compiler Lab — Dev Server Launcher" -ForegroundColor Cyan
Write-Host ("=" * 48) -ForegroundColor Cyan
Write-Host ""

# ── Backend dependencies ──────────────────────────────────────
Write-Host "[1/3] Installing backend Python dependencies..." -ForegroundColor Yellow
Push-Location "$root\backend"
pip install -r requirements.txt -q
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] pip install failed." -ForegroundColor Red
    Pop-Location
    exit 1
}
Pop-Location
Write-Host "      Done." -ForegroundColor Green

# ── Frontend dependencies ─────────────────────────────────────
Write-Host "[2/3] Installing frontend Node dependencies..." -ForegroundColor Yellow
Push-Location "$root\frontend"
npm install --silent
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERROR] npm install failed." -ForegroundColor Red
    Pop-Location
    exit 1
}
Pop-Location
Write-Host "      Done." -ForegroundColor Green

# ── Start servers ─────────────────────────────────────────────
Write-Host "[3/3] Starting servers..." -ForegroundColor Yellow

# Backend — FastAPI on :8000
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$root\backend'; uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload"
) -WindowStyle Normal

Start-Sleep -Seconds 2

# Frontend — Vite on :5173
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$root\frontend'; npm run dev"
) -WindowStyle Normal

Start-Sleep -Seconds 3

Write-Host ""
Write-Host "Servers launched:" -ForegroundColor Green
Write-Host "  Backend  -> http://127.0.0.1:8000" -ForegroundColor Green
Write-Host "  Frontend -> http://127.0.0.1:5173" -ForegroundColor Green
Write-Host ""
Write-Host "Open http://127.0.0.1:5173 in your browser." -ForegroundColor Cyan
