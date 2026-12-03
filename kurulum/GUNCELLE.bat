@echo off
rem Labora sunucu kodunu GUNCELLER. Ayarlariniza (.env) ve veritabanina DOKUNMAZ.
rem Kullanim: yeni surumun server/web dosyalarini bu klasorun yanina (ayni yere,
rem eski kurulumu yaptiginiz klasorun ustune) koyup bu dosyayi calistirin.
echo ============================================
echo  Labora GUNCELLEME
echo  Bu islem sadece program kodunu gunceller.
echo  Ayarlariniz ve veritabaniniz korunur.
echo ============================================
echo.
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0SUNUCU_KUR.ps1"
echo.
echo Guncelleme bitti. Sunucuyu yeniden baslatmayi unutmayin
echo (calisan "Labora Sunucuyu Baslat" penceresini kapatip tekrar acin).
pause
