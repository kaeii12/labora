# Labora - Sunucu + Panel'i bu bilgisayara kurar (ogretmen bilgisayari). SUNUCU_KUR.bat bunu acar.
# Yonetici gerektirir (kurulum klasoru + guvenlik duvari kurali icin).
$ErrorActionPreference = 'Stop'

# Proje klasorunu bulmaya calis: once bilinen sabit yolu dene, sonra bu dosyanin
# yani basinda bulundugu klasore gore tahmin et, hicbiri tutmazsa sor.
# Bu .bat/.ps1'i masaustunden, baska bir klasorden, nereden calistirirsaniz calistirin
# calismasi icin buradaki yol listesine kendi bilgisayarinizdaki gercek yolu ekleyebilirsiniz.
$adaylar = @(
  'C:\SinifYonetim\Labora_GELISTIRME\Labora_GELISTIRME',
  (Split-Path -Parent $PSScriptRoot)
)
$root = $null
foreach ($a in $adaylar) {
  if ($a -and (Test-Path (Join-Path $a 'server\package.json'))) { $root = $a; break }
}
while (-not $root) {
  Write-Host ''
  Write-Host 'Proje klasoru otomatik bulunamadi (agent, server, web klasorlerini iceren klasor).'
  $yol = (Read-Host 'Yol (ornek C:\SinifYonetim\Labora_GELISTIRME\Labora_GELISTIRME)').Trim('" ')
  if (-not $yol) { throw 'Yol girilmedi.' }
  if (Test-Path (Join-Path $yol 'server\package.json')) { $root = $yol }
  else { Write-Host "Orada server\package.json yok: $yol" }
}
Write-Host "Proje klasoru: $root"

# 0) On kosullar: Node.js bu bilgisayarda onceden kurulu olmali.
#    (PostgreSQL de kurulu olmali; onu asagida DATABASE_URL asamasinda gercek
#    bir baglanti denemesiyle kontrol ediyoruz, cunku kurulu olup olmadigini
#    servis adindan/yolundan tahmin etmek guvenilir degil.)
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host ''
  Write-Host 'HATA: Node.js bu bilgisayarda bulunamadi.'
  Write-Host 'Once https://nodejs.org adresinden LTS surumunu kurun (varsayilan ayarlarla),'
  Write-Host 'ardindan bu pencereyi kapatip kurulumu baska bir admin pencereden tekrar baslatin.'
  throw 'Node.js bulunamadi.'
}
Write-Host ("Node.js bulundu: " + (node -v))

# 1) Bagimliliklari hazirla (henuz yapilmadiysa)
if (-not (Test-Path (Join-Path $root 'server\node_modules'))) {
  Write-Host 'Sunucu bagimliliklari kuruluyor (npm install)...'
  Push-Location (Join-Path $root 'server'); npm install; Pop-Location
  if ($LASTEXITCODE -ne 0) { throw 'npm install (server) basarisiz.' }
}
if (-not (Test-Path (Join-Path $root 'web\dist\index.html'))) {
  Write-Host 'Panel derleniyor (npm run build)...'
  Push-Location (Join-Path $root 'web'); npm install; npm run build; Pop-Location
  if ($LASTEXITCODE -ne 0) { throw 'npm run build (web) basarisiz.' }
}

# 2) Kurulum klasoru
$dest = 'C:\Labora\Sunucu'
New-Item -ItemType Directory -Force -Path $dest | Out-Null

# 3) Dosyalari kopyala (server + web\dist); .env varsa dokunma
Write-Host 'Dosyalar kopyalaniyor...'
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'server') | Out-Null
foreach ($d in 'src', 'migrations', 'scripts', 'node_modules') {
  $s = Join-Path $root "server\$d"
  if (Test-Path $s) {
    Copy-Item $s (Join-Path $dest "server\$d") -Recurse -Force
  }
}
foreach ($f in 'schema.sql', 'package.json', 'package-lock.json') {
  $s = Join-Path $root "server\$f"
  if (Test-Path $s) { Copy-Item $s (Join-Path $dest "server\$f") -Force }
}
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'web') | Out-Null
Copy-Item (Join-Path $root 'web\dist') (Join-Path $dest 'web\dist') -Recurse -Force

# 3b) Veritabani baglantisini GERCEKTEN test eden yardimci fonksiyon.
#     Sadece metnin "postgresql://" ile baslamasina bakmak yetmez (gecen sefer
#     DATABASE_URL=123 gibi bir deger kabul edilip kaydedilmisti) - bu yuzden
#     az once kopyaladigimiz server/node_modules icindeki 'pg' kutuphanesiyle
#     gercek bir baglanti deniyoruz.
function Test-LaboraDbUrl {
  param([string]$Url)
  if ($Url -notmatch '^(postgres(ql)?):\/\/\S+$') { return $false }
  $testJs = Join-Path $env:TEMP 'labora_db_test.js'
  $kod = @'
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.argv[2], connectionTimeoutMillis: 5000 });
pool.query('SELECT 1').then(() => { console.log('OK'); process.exit(0); })
  .catch(e => { console.error(e.message); process.exit(1); });
'@
  [IO.File]::WriteAllText($testJs, $kod, (New-Object Text.UTF8Encoding($false)))
  Push-Location (Join-Path $dest 'server')
  $cikti = & node $testJs $Url 2>&1
  $basarili = ($LASTEXITCODE -eq 0)
  Pop-Location
  if (-not $basarili) { Write-Host ("  Baglanti kurulamadi: " + $cikti) }
  return $basarili
}

# 4) .env (ilk kurulumda sorar; varsa ve DATABASE_URL gecersizse onarir)
$envPath = Join-Path $dest 'server\.env'
if (-not (Test-Path $envPath)) {
  Write-Host ''
  Write-Host '--- Sunucu ayarlari ---'
  Write-Host 'ONEMLI: PostgreSQL bu bilgisayarda ONCEDEN kurulu ve calisiyor olmali.'
  $port = Read-Host 'Port [3002]'
  if (-not $port) { $port = '3002' }
  $db = $null
  do {
    $girdi = Read-Host 'Veritabani adresi (DATABASE_URL) - ornek: postgresql://postgres:SIFRENIZ@127.0.0.1:5432/sinif_yonetim'
    if (-not $girdi) { Write-Host '  Bos gecilemez, gercek bir adres yazmalisiniz.'; continue }
    if ($girdi -notmatch '^(postgres(ql)?):\/\/\S+$') {
      Write-Host '  Gecersiz: "postgresql://kullanici:sifre@sunucu:port/veritabani" formatinda olmali.'
      continue
    }
    Write-Host '  Baglanti test ediliyor...'
    if (Test-LaboraDbUrl $girdi) { $db = $girdi; Write-Host '  Baglanti basarili.' }
  } while (-not $db)
  $tuser = Read-Host 'Ogretmen kullanici adi [ogretmen]'
  if (-not $tuser) { $tuser = 'ogretmen' }
  $tpass = ''
  while ($tpass.Length -lt 6) {
    $sec = Read-Host 'Ogretmen sifresi (en az 6 karakter)' -AsSecureString
    $tpass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  }
  $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $pair = -join ((1..24) | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
  $envText = @"
PORT=$port
DATABASE_URL=$db
TEACHER_USER=$tuser
TEACHER_PASSWORD=$tpass
AGENT_PAIRING_KEY=$pair
SECURE_COOKIES=0
CLASSTOOLS_ENABLED=1
PAIRING_REQUESTS_ENABLED=1
ALLOW_INSECURE_PAIRING=1
PAIRING_ENFORCE=1
FILES_ENABLED=1
BROADCAST_ENABLED=1
"@
  [IO.File]::WriteAllText($envPath, $envText, (New-Object Text.UTF8Encoding($false)))
  Write-Host "Olusturuldu: $envPath"
} else {
  Write-Host ".env zaten var: $envPath (bu calistirma sadece kodu gunceller, ayarlariniza dokunmaz)"
  $envMetin = [IO.File]::ReadAllText($envPath)
  $port = ([regex]::Match($envMetin, '(?m)^PORT=(\d+)')).Groups[1].Value
  if (-not $port) { $port = '3002' }

  # Mevcut DATABASE_URL gecerli mi? (format + gercek baglanti) degilse onar.
  $mevcutDb = ([regex]::Match($envMetin, '(?m)^DATABASE_URL=(.*)$')).Groups[1].Value
  $dbGecerli = $false
  if ($mevcutDb -match '^(postgres(ql)?):\/\/\S+$') {
    Write-Host 'Mevcut veritabani baglantisi test ediliyor...'
    $dbGecerli = Test-LaboraDbUrl $mevcutDb
  }
  if (-not $dbGecerli) {
    Write-Host ''
    Write-Host 'UYARI: .env icindeki DATABASE_URL gecersiz veya baglanti kurulamiyor.'
    Write-Host 'Dogru adresi girin (PostgreSQL bu bilgisayarda calisiyor olmali).'
    $yeniDb = $null
    do {
      $girdi = Read-Host 'Veritabani adresi (DATABASE_URL) - ornek: postgresql://postgres:SIFRENIZ@127.0.0.1:5432/sinif_yonetim'
      if (-not $girdi) { Write-Host '  Bos gecilemez.'; continue }
      if ($girdi -notmatch '^(postgres(ql)?):\/\/\S+$') { Write-Host '  Gecersiz format.'; continue }
      Write-Host '  Baglanti test ediliyor...'
      if (Test-LaboraDbUrl $girdi) { $yeniDb = $girdi; Write-Host '  Baglanti basarili.' }
    } while (-not $yeniDb)
    if ($envMetin -match '(?m)^DATABASE_URL=.*$') {
      $envMetin = [regex]::Replace($envMetin, '(?m)^DATABASE_URL=.*$', ('DATABASE_URL=' + $yeniDb))
    } else {
      $envMetin = $envMetin.TrimEnd() + "`r`nDATABASE_URL=$yeniDb`r`n"
    }
    [IO.File]::WriteAllText($envPath, $envMetin, (New-Object Text.UTF8Encoding($false)))
    Write-Host 'DATABASE_URL guncellendi.'
  }

  # Var olan kurulumlarda eksikse, isteğe bagli modulleri de ac (siz sorarsaniz zaten boyle istediniz)
  $envMetin = [IO.File]::ReadAllText($envPath)
  $eklenecek = @()
  foreach ($bayrak in 'PAIRING_REQUESTS_ENABLED=1','ALLOW_INSECURE_PAIRING=1','PAIRING_ENFORCE=1','FILES_ENABLED=1','BROADCAST_ENABLED=1') {
    $ad = $bayrak.Split('=')[0]
    if ($envMetin -notmatch "(?m)^$ad=") { $eklenecek += $bayrak }
  }
  if ($eklenecek.Count -gt 0) {
    Add-Content -Path $envPath -Value ("`r`n" + ($eklenecek -join "`r`n")) -Encoding UTF8
    Write-Host ("Eklendi (" + $envPath + "): " + ($eklenecek -join ', '))
  }
}

# 4b) Dosya modulu acildiysa veritabani tablolarini olustur (tekrar calistirilabilir, zararsiz)
if ((Get-Content $envPath -Raw) -match '(?m)^FILES_ENABLED=1') {
  Write-Host 'Dosya modulu veritabani tablolari kontrol ediliyor...'
  Push-Location (Join-Path $dest 'server')
  node scripts/migrate-0600.mjs
  Pop-Location
}

# 5) Baslatma dosyasi + paneli acma kisayolu
$batPath = Join-Path $dest 'Sunucuyu_Baslat.bat'
@"
@echo off
cd /d "%~dp0server"
title Labora Sunucu
echo Labora Sunucu baslatiliyor... Bu pencereyi kapatmak sunucuyu durdurur.
node --env-file=.env src\index.js
pause
"@ | Out-File -FilePath $batPath -Encoding ascii -Force

$urlPath = Join-Path $dest 'Paneli_Ac.url'
@"
[InternetShortcut]
URL=http://127.0.0.1:$port/
"@ | Out-File -FilePath $urlPath -Encoding ascii -Force

# 6) Guvenlik duvari kurali
$rule = "Labora Sunucu ($port)"
if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private,Domain | Out-Null
  Write-Host "Guvenlik duvari kurali eklendi: $rule"
}

# 7) Kaldirma: kalici bir kaldirma dosyasi + "Program Ekle/Kaldir" kaydi (tum kullanicilar icin, HKLM)
$kaldirDir = 'C:\ProgramData\Labora'
New-Item -ItemType Directory -Force -Path $kaldirDir | Out-Null
$kaldirPath = Join-Path $kaldirDir 'Kaldir-Sunucu.bat'
@"
@echo off
reg delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraSunucu" /f >nul 2>&1
netsh advfirewall firewall delete rule name="$rule" >nul 2>&1
rmdir /s /q "$dest" >nul 2>&1
rmdir /s /q "%ProgramData%\Microsoft\Windows\Start Menu\Programs\Labora" >nul 2>&1
echo Labora Sunucu kaldirildi. (Sunucuyu calisiyorsa once pencereyi kapatin.)
start /min cmd /c del "%~f0"
"@ | Out-File -FilePath $kaldirPath -Encoding ascii -Force

try {
  $k = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LaboraSunucu'
  New-Item -Path $k -Force | Out-Null
  Set-ItemProperty -Path $k -Name 'DisplayName' -Value 'Labora Sunucu'
  Set-ItemProperty -Path $k -Name 'DisplayVersion' -Value '0.7.0'
  Set-ItemProperty -Path $k -Name 'Publisher' -Value 'Labora'
  Set-ItemProperty -Path $k -Name 'UninstallString' -Value ('"' + $kaldirPath + '"')
  Set-ItemProperty -Path $k -Name 'NoModify' -Value 1 -Type DWord
  Set-ItemProperty -Path $k -Name 'NoRepair' -Value 1 -Type DWord
  Set-ItemProperty -Path $k -Name 'EstimatedSize' -Value 40000 -Type DWord
} catch {}

# 8) Baslat menusu (tum kullanicilar)
try {
  $sm = 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Labora'
  New-Item -ItemType Directory -Force -Path $sm | Out-Null
  $wsh = New-Object -ComObject WScript.Shell
  $l1 = $wsh.CreateShortcut((Join-Path $sm 'Labora Sunucuyu Baslat.lnk')); $l1.TargetPath = $batPath; $l1.Save()
  $l2 = $wsh.CreateShortcut((Join-Path $sm 'Labora Panelini Ac.lnk')); $l2.TargetPath = $urlPath; $l2.Save()
  $l3 = $wsh.CreateShortcut((Join-Path $sm 'Labora Sunucuyu Kaldir.lnk')); $l3.TargetPath = $kaldirPath; $l3.Save()
} catch {}

Write-Host ''
Write-Host "KURULDU: $dest  (port: $port)"
Write-Host 'Baslatmak icin: Baslat menusu > Labora > "Labora Sunucuyu Baslat".'
Write-Host 'Kaldirmak icin: Ayarlar > Uygulamalar > "Labora Sunucu" veya Baslat menusu > Labora > "Labora Sunucuyu Kaldir".'
