@echo off
rem Ogretmen bilgisayarinda calistirin. Yonetici izni ister (Program Dosyalari'na
rem yazmak ve guvenlik duvari kurali eklemek icin).
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0SUNUCU_KUR.ps1"
echo.
pause
