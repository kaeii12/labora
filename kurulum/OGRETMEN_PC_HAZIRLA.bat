@echo off
rem Ogretmen bilgisayarinda calistirin. Gerekirse yonetici izni ister (guvenlik duvari kurali icin).
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0OGRETMEN_PC_HAZIRLA.ps1"
echo.
pause
