@echo off
rem Bu dosya kurulum paketinin icindedir (USB/klasor). Gercek kaldirma islemi
rem bilgisayarin kendi diskine (yerel) yazilan kalici kaldirma dosyasi ile yapilir,
rem o yuzden once onu calistirmayi deneriz; yoksa (cok eski bir kurulumsa) burada
rem kendimiz temel temizligi yapariz.
set "KALICI=%LOCALAPPDATA%\Labora\Kaldir-Agent.bat"
if exist "%KALICI%" (
  call "%KALICI%"
) else (
  taskkill /im SinifAgent.exe /f >nul 2>&1
  reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v LaboraAgent /f >nul 2>&1
  reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraAgent" /f >nul 2>&1
  echo Labora Agent durduruldu ve otomatik baslatma kaldirildi.
  echo Dosyalar silinmedi; isterseniz C:\Labora klasorunu elle silin.
)
pause
