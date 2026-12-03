@echo off
cd /d "%~dp0"
set "PS=%~dp0KUR.ps1"
if not exist "%PS%" set "PS=%~dp0OGRENCI_KUR.ps1"
if not exist "%PS%" (
  echo HATA: KUR.ps1 bulunamadi. OgrenciPaketi klasorunun TAMAMINI kopyalayin.
  pause
  exit /b 1
)
if not exist "%~dp0Agent\SinifAgent.exe" (
  echo HATA: Agent klasoru yok. Bu dosyayi kurulum klasorunden degil, ogretmen bilgisayarinda
  echo OGRETMEN_PC_HAZIRLA.bat ile uretilen OgrenciPaketi klasorunden calistirin.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS%"
echo.
pause
