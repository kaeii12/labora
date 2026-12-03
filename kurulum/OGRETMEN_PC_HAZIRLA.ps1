# Labora - OGRETMEN bilgisayarinda calistirilir. Ogrenci kurulum paketini uretir.
# Gerekenler: .NET SDK 10 (agent'i derlemek icin; zaten kullaniyorsunuz), internet (ilk derleme icin).
$ErrorActionPreference = 'Stop'
# Proje klasorunu bulmaya calis: once bilinen sabit yolu dene, sonra bu dosyanin
# bulundugu klasore gore tahmin et, hicbiri tutmazsa sor. Boylece bu .bat'i
# nereden calistirirsaniz calistirin calismasi gerekir.
$adaylar = @(
  'C:\SinifYonetim\Labora_GELISTIRME\Labora_GELISTIRME',
  (Split-Path -Parent $PSScriptRoot)
)
$root = $null
foreach ($a in $adaylar) {
  if ($a -and (Test-Path (Join-Path $a 'agent\SinifAgent.csproj'))) { $root = $a; break }
}
while (-not $root) {
  Write-Host ''
  Write-Host 'Proje klasoru otomatik bulunamadi (agent, server, web klasorlerini iceren klasor).'
  $yol = (Read-Host 'Yol (ornek C:\SinifYonetim\Labora_GELISTIRME\Labora_GELISTIRME)').Trim('" ')
  if (-not $yol) { throw 'Yol girilmedi.' }
  if (Test-Path (Join-Path $yol 'agent\SinifAgent.csproj')) { $root = $yol }
  else { Write-Host "Orada agent\SinifAgent.csproj yok: $yol" }
}
Write-Host "Proje klasoru: $root"
$csproj = Join-Path $root 'agent\SinifAgent.csproj'
# Port'u once kurulu/calisan sunucunun .env'inden oku (SUNUCU_KUR.bat ile kurulduysa),
# yoksa gelistirme klasorundeki .env'e bak - boylece iki .env'in birbirinden
# farkli olmasi yuzunden yanlis port yazilmaz.
$envfKurulu = 'C:\Labora\Sunucu\server\.env'
$envfDev = Join-Path $root 'server\.env'
$envf = if (Test-Path $envfKurulu) { $envfKurulu } else { $envfDev }
$out = Join-Path $root 'OgrenciPaketi'

# 1) Sunucu portu (.env) ve bu bilgisayarin yerel ag adresi
$port = '3000'
if (Test-Path $envf) {
  Write-Host "Port su dosyadan okunuyor: $envf"
  $m = [regex]::Match([IO.File]::ReadAllText($envf), '(?m)^\uFEFF?\s*PORT\s*=\s*(\d+)')
  if ($m.Success) { $port = $m.Groups[1].Value }
}
$ip = $null
try {
  $ip = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } |
    Select-Object -First 1).IPv4Address.IPAddress
} catch {}
if (-not $ip) { $ip = Read-Host 'Ag adresi otomatik bulunamadi. Bu bilgisayarin IPv4 adresini yazin (ornek 192.168.1.20)' }
Write-Host "Sunucu: $ip port $port"

# 2) Guvenlik duvari: ogrenci bilgisayarlari bu porta baglanabilsin (yalnizca Ozel/Etki alani aglari)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$rule = 'Labora Sunucu (' + $port + ')'
if ($isAdmin) {
  if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private,Domain | Out-Null
    Write-Host "Guvenlik duvari kurali eklendi: $rule"
  } else { Write-Host "Guvenlik duvari kurali zaten var." }
} else {
  Write-Host "UYARI: Yonetici olarak calismadigi icin guvenlik duvari kurali eklenmedi. Ogrenci baglanamazsa bu dosyayi 'Yonetici olarak calistir' ile tekrar acin."
}

# 3) Agent'i kendi icinde .NET'i tasiyan (self-contained) paket olarak yayinla: ogrenci PC'ye .NET kurmak gerekmez
$agentOut = Join-Path $out 'Agent'
if (Test-Path $agentOut) { Remove-Item $agentOut -Recurse -Force }
New-Item -ItemType Directory -Force -Path $agentOut | Out-Null
Push-Location (Join-Path $root 'agent')
try {
  dotnet publish SinifAgent.csproj -c Release -r win-x64 --self-contained true -o $agentOut
  if ($LASTEXITCODE -ne 0) { throw "dotnet publish basarisiz (kod $LASTEXITCODE). Hata metnini kaydedip bildirin." }
} finally { Pop-Location }
if (-not (Test-Path (Join-Path $agentOut 'SinifAgent.exe'))) { throw 'SinifAgent.exe uretilemedi.' }
# Gizli bilgi icerebilecek yerel yapilandirma pakete GIRMESIN
Remove-Item (Join-Path $agentOut 'agent-config*.json') -Force -ErrorAction SilentlyContinue

# 4) Ogrenci kurulum dosyalari
Copy-Item (Join-Path $PSScriptRoot 'OGRENCI_KUR.bat') (Join-Path $out 'KUR.bat') -Force
Copy-Item (Join-Path $PSScriptRoot 'OGRENCI_KUR.ps1') (Join-Path $out 'KUR.ps1') -Force
Copy-Item (Join-Path $PSScriptRoot 'OGRENCI_KALDIR.bat') (Join-Path $out 'KALDIR.bat') -Force
[IO.File]::WriteAllText((Join-Path $out 'sunucu.txt'), "ws://${ip}:${port}/ws/agent")

Write-Host ''
Write-Host "HAZIR: $out"
Write-Host 'Bu klasoru (OgrenciPaketi) USB ile ogrenci bilgisayarina goturun, orada KUR.bat dosyasina cift tiklayin.'
Write-Host "Ogretmen panelinde 'Eslestirme'yi 10 dk acik tutmayi unutmayin (ilk kurulumda onay gerekir)."
