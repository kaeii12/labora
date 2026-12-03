# Labora - OGRENCI bilgisayarinda calistirilir (yonetici gerekmez). KUR.bat bunu acar.
$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot 'Agent'
if (-not (Test-Path (Join-Path $src 'SinifAgent.exe'))) { throw 'Agent klasoru ya da SinifAgent.exe bulunamadi. OgrenciPaketi klasorunu eksiksiz kopyaladiniz mi?' }
$server = (Get-Content (Join-Path $PSScriptRoot 'sunucu.txt') -Raw).Trim()

$id = Read-Host 'Bu bilgisayarin adi (ornek LAB-03, LAB-01..LAB-24)'
$id = $id.Trim().ToUpper()
if ($id -notmatch '^[A-Z0-9][A-Z0-9_-]{1,31}$') { throw 'Gecersiz ad. Yalnizca harf, rakam, - ve _ kullanin.' }

# Kurulum klasoru
$dest = 'C:\Labora\Agent'
try { New-Item -ItemType Directory -Force -Path $dest | Out-Null; $t = Join-Path $dest '.w'; Set-Content $t 'x'; Remove-Item $t }
catch { $dest = Join-Path $env:LOCALAPPDATA 'Labora\Agent'; New-Item -ItemType Directory -Force -Path $dest | Out-Null }

# Calisan eski kopyayi durdur
Get-Process -Name SinifAgent -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800

$cfgPath = Join-Path $dest 'agent-config.json'
$keep = $null
if (Test-Path $cfgPath) { $keep = Get-Content $cfgPath -Raw | ConvertFrom-Json }  # eski eslesme anahtari varsa korunur

Copy-Item (Join-Path $src '*') $dest -Recurse -Force

$cfg = [ordered]@{
  serverUrl = $server; deviceId = $id; displayName = $id
  pairingKey = ''; captureIntervalMs = 2000; enableAutoPairing = $true
}
if ($keep -and $keep.deviceId -eq $id -and $keep.pairingKey) { $cfg.pairingKey = $keep.pairingKey }
[IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

# Oturum acilinca otomatik baslat (kullanici duzeyi, yonetici gerekmez)
$exe = Join-Path $dest 'SinifAgent.exe'
Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'LaboraAgent' -Value ('"' + $exe + '"')

# --- Kaldirma: USB/paket klasoru sonradan yerinde olmayabilir, bu yuzden kalici bir
#     kaldirma dosyasi yerel diske yaziyoruz ve "Program Ekle/Kaldir"a kayit ediyoruz ---
$kaldirDir = Join-Path $env:LOCALAPPDATA 'Labora'
New-Item -ItemType Directory -Force -Path $kaldirDir | Out-Null
$kaldirPath = Join-Path $kaldirDir 'Kaldir-Agent.bat'
$kaldirContent = @"
@echo off
taskkill /IM SinifAgent.exe /F >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v LaboraAgent /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraAgent" /f >nul 2>&1
rmdir /s /q "$dest" >nul 2>&1
rmdir /s /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Labora" >nul 2>&1
echo Labora Ajani kaldirildi.
start /min cmd /c del "%~f0"
"@
[IO.File]::WriteAllText($kaldirPath, $kaldirContent, (New-Object Text.UTF8Encoding($false)))

try {
  New-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraAgent' -Force | Out-Null
  $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraAgent'
  Set-ItemProperty -Path $k -Name 'DisplayName' -Value 'Labora Sinif Ajani'
  Set-ItemProperty -Path $k -Name 'DisplayVersion' -Value '0.7.0'
  Set-ItemProperty -Path $k -Name 'Publisher' -Value 'Labora'
  Set-ItemProperty -Path $k -Name 'DisplayIcon' -Value $exe
  Set-ItemProperty -Path $k -Name 'UninstallString' -Value ('"' + $kaldirPath + '"')
  Set-ItemProperty -Path $k -Name 'NoModify' -Value 1 -Type DWord
  Set-ItemProperty -Path $k -Name 'NoRepair' -Value 1 -Type DWord
  Set-ItemProperty -Path $k -Name 'EstimatedSize' -Value 20000 -Type DWord
} catch {}

# Baslat menusunde de goruneyim bir kisayol (kolay bulunsun diye; Program Ekle/Kaldir zaten kayitli)
try {
  $sm = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Labora'
  New-Item -ItemType Directory -Force -Path $sm | Out-Null
  $wsh = New-Object -ComObject WScript.Shell
  $lnk = $wsh.CreateShortcut((Join-Path $sm 'Labora Ajanini Kaldir.lnk'))
  $lnk.TargetPath = $kaldirPath
  $lnk.IconLocation = $exe
  $lnk.Save()
} catch {}

Start-Process -FilePath $exe -WorkingDirectory $dest
Write-Host ''
Write-Host "KURULDU: $dest  (ad: $id, sunucu: $server)"
Write-Host 'Agent ekranda bir eslestirme kodu gosterebilir: ogretmen panelinde Eslestirme acikken onaylayin.'
Write-Host 'Kaldirmak icin: Ayarlar > Uygulamalar > "Labora Sinif Ajani" veya Baslat menusu > Labora > "Labora Ajanini Kaldir".'
