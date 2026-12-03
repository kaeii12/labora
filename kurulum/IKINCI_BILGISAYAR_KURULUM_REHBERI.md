# Labora — İkinci (öğrenci) bilgisayar kurulumu

Öğrenci bilgisayarına **yalnızca Agent** kurulur. Node, PostgreSQL veya .NET kurmanız gerekmez.
Sunucu ve panel öğretmen bilgisayarında kalır.

> Bu betikler henüz her ortamda denenmedi. İlk denemede hata olursa ekrandaki metni kaydedip bir issue açın.
> Çalışan LAB-01 ve okul bilgisayarlarında bu paketi denemeyin. Önce ikinci test bilgisayarında deneyin.

## A) Öğretmen bilgisayarında (bir kez, ~3–5 dk)
1. Sunucunun çalıştığından ve `.env`'de `BROADCAST_ENABLED=1` olduğundan emin olun.
2. `Labora_GELISTIRME\kurulum\OGRETMEN_PC_HAZIRLA.bat` dosyasına çift tıklayın. Yönetici izni isteyecek, **Evet** deyin.
   - Sunucu adresini ve portu (`.env` → `PORT`) kendisi bulur.
   - Güvenlik duvarında o porta, yalnızca Özel/Etki Alanı ağlarından gelen bağlantıya izin verir.
   - Agent'ı, .NET'i içinde taşıyan paket olarak derler (`dotnet publish`; ilk seferde internet gerekir).
3. Bitince `Labora_GELISTIRME\OgrenciPaketi` klasörü oluşur. Bunu USB belleğe kopyalayın.
4. Bilgisayarların aynı ağda olması gerekir (aynı Wi-Fi/kablolu ağ). Ağ "Genel" ise Windows duvarı bağlantıyı engeller. Ağı **Özel** yapın.

## B) Öğrenci bilgisayarında (~1 dk)
1. `OgrenciPaketi` klasörünü bilgisayara kopyalayın (içindeki `Agent`, `KUR.bat`, `KUR.ps1`, `sunucu.txt` birlikte durmalı).
2. `KUR.bat` dosyasına çift tıklayın. Bilgisayar adını sorar (örnek `LAB-03`). Panel yuvaları `LAB-01…LAB-24` adlarıyla eşlediği için bu biçimi kullanın.
3. Betik Agent'ı `C:\Labora\Agent` klasörüne kopyalar, ayarı yazar, her oturum açılışında otomatik başlatmayı ekler ve Agent'ı çalıştırır.

## C) Eşleştirme (ilk kurulumda)
1. Öğretmen panelinde `http://localhost:<PORT>` açıkken **Eşleştirme**'yi 10 dk açın.
2. Öğrenci Agent'ı ekranda kod gösterir. Panelden onaylayın.
3. Panelde `LAB-03` kartı yeşil (çevrimiçi) olur.

## D) Hızlı kontrol
- Kart çevrimiçi → ekran önizlemesi geliyor mu?
- Ekran Yayını → "Tümü" → öğrenci bilgisayarında yayın penceresi açılıyor mu?
- Önizlemeye tıklayıp büyütünce görüntü netleşiyor mu?
- Dosya gönder/topla çalışıyor mu?

## Sorun giderme
| Belirti | Çözüm |
|---|---|
| Kart çevrimdışı kalıyor | Öğrenci PC'de tarayıcıdan `http://<öğretmen-IP>:<PORT>` açılıyor mu? Açılmıyorsa güvenlik duvarı veya ağ "Genel" sorunudur. |
| Kod gösterilmiyor / onay gelmiyor | Panelde Eşleştirme açık mı (10 dk süre doluyor)? |
| Öğretmen IP'si değişti | `OGRETMEN_PC_HAZIRLA.bat` dosyasını tekrar çalıştırıp `sunucu.txt`'yi yeni pakette güncelleyin. Önceden kurulu bilgisayarda `C:\Labora\Agent\agent-config.json` içindeki `serverUrl` adresini düzeltin. |
| Agent'ı kaldırmak | `KALDIR.bat` (durdurur ve otomatik başlatmayı siler; dosyalar kalır). |

## Güvenlik notları
- Pakette eşleştirme anahtarı veya `.env` yoktur. Bağlantı onayı panelden verilir.
- `ALLOW_INSECURE_PAIRING=1` ve `ws://` yalnızca güvenilir okul/test ağı içindir. Gerçek dağıtımda HTTPS/WSS önerilir.
- Ekran yayını, öğrencilere salt okunur görüntü gönderir. Yayın kaydı yapılmaz.
