<p align="center">
  <img src="docs/img/LaboraGenel.png" alt="Labora Sınıf Yönetim Sistemi" width="420">
</p>

# Labora — Sınıf Yönetim Sistemi

Bilgisayar laboratuvarlarında öğretmenin öğrenci ekranlarını izlemesini, ekranını yayınlamasını ve sınıfı tek bir web panelinden yönetmesini sağlayan, **yerel ağda çalışan** bir sınıf yönetim sistemidir.

> **Durum:** Erken geliştirme sürümü (v0.7). Yalnızca ayrılmış, güvenilir bir laboratuvar ağında kullanın. Bkz. [Güvenlik ve sınırlar](#güvenlik-ve-sınırlar).

## Şeffaflık ilkesi

Öğrenci tarafındaki ajan **gizli çalışmaz**: pencere başlığında "Ekran paylaşımı açık" yazar ve kullanıcı ekranının paylaşıldığını her zaman görür. Sistemi yalnızca ders amacıyla, okul yönetiminin izniyle kullanın ve öğrencileri önceden bilgilendirin.

## Özellikler

**Temel**
- Tüm öğrenci bilgisayarlarının canlı ekran önizlemesi, tek cihazı büyütme
- Tek veya toplu mesaj gönderme
- Ekran kilitleme, karartma, kilidi açma (10 dakika sonra kendiliğinden açılır)
- Uzaktan kapatma / yeniden başlatma (30 saniye geri sayım) ve iptal
- Bağlı / çevrimdışı takibi, toplu seçim, filtreleme

**İsteğe bağlı modüller** (`.env` ile açılır, varsayılan kapalı)
- **Öğretmen ekranı yayını** ve yüksek kaliteli izleme (`BROADCAST_ENABLED`)
- **Sınıf araçları** (`CLASSTOOLS_ENABLED`): site/uygulama kısıtlama oturumları (hazır "yapay zekâ siteleri" listesi, profiller), anlık anket, USB takıldı uyarısı, rastgele bilgisayar seçimi
- **Dosya gönderme ve ödev toplama** (`FILES_ENABLED`)

**Ders yönetimi**
- Ders kaydı ve öğrenci adı: "İsim İste" ile ders başlatma, "Dersi Bitir", CSV dışa aktarma
- "Geçmişi temizle": eski kayıtları arşivleme, geri getirme veya kalıcı silme

**Cihaz ve hesap yönetimi**
- Cihaz başına anahtar, öğretmen onaylı eşleştirme (varsayılan kapalı), cihaz engelleme
- Panelden öğretmen parolasını değiştirme ve genel eşleştirme anahtarını yenileme

## Mimari

```
Öğrenci PC'leri (SinifAgent.exe) <-- WebSocket --> Öğretmen PC (Node.js + PostgreSQL) <-- HTTP/WS --> Panel (tarayıcı)
```

| Klasör | İçerik |
|---|---|
| `agent/` | .NET Windows Forms öğrenci ajanı |
| `server/` | Node.js (Fastify, ws) sunucu, veritabanı şeması ve geçişler |
| `web/` | React öğretmen paneli (Vite) |
| `kurulum/` | Windows kurulum betikleri (sunucu, öğretmen PC hazırlığı, öğrenci ajanı) |
| `docs/` | Görseller |

## Kurulum

Gereksinimler: Windows 10/11, Node.js 20 veya üzeri, PostgreSQL (boş bir veritabanı), .NET SDK (yalnızca ajanı derleyen bilgisayarda).

### Elle kurulum (öğretmen bilgisayarı)

```powershell
cd server
Copy-Item .env.example .env      # .env dosyasını düzenleyin (parola, eşleştirme anahtarı, veritabanı)
npm install
cd ..\web
npm install
npm run build
cd ..\server
npm start                        # http://localhost:3000
```

Dosya modülünü kullanacaksanız, `.env` içinde `FILES_ENABLED=1` yapmadan önce bir kez `node scripts/migrate-0600.mjs` çalıştırın. Tablolar sunucu ilk açılışta oluşturulur.

### Betiklerle kurulum

`kurulum/` klasöründeki betikler aynı adımları kolaylaştırır:

| Betik | Ne yapar |
|---|---|
| `SUNUCU_KUR.bat` | Sunucuyu `C:\Labora\Sunucu` altına kurar, `.env` değerlerini sorar, güvenlik duvarı kuralı ve Başlat menüsü kısayolları ekler |
| `OGRETMEN_PC_HAZIRLA.bat` | Ajanı derleyip öğrenci bilgisayarlara götürülecek `OgrenciPaketi` klasörünü üretir |
| `OGRENCI_KUR.bat` | Öğrenci bilgisayarında ajanı kurar, oturum açılışında otomatik başlatır |
| `OGRENCI_KALDIR.bat` | Ajanı kaldırır |
| `GUNCELLE.bat` | Güncelleme |

Betikler henüz her ortamda denenmedi; ilk denemeyi bir test bilgisayarında yapın. Öğrenci bilgisayar kurulumunun ayrıntıları: [`kurulum/IKINCI_BILGISAYAR_KURULUM_REHBERI.md`](kurulum/IKINCI_BILGISAYAR_KURULUM_REHBERI.md).

### Ajan yapılandırması

`agent/agent-config.example.json` dosyasını `agent-config.json` olarak kopyalayıp `serverUrl`, `deviceId` ve eşleştirme bilgilerini doldurun. Gerçek `agent-config.json` ve `.env` dosyalarını **asla depoya yüklemeyin** (`.gitignore` bunları dışarıda tutar).

## Güvenlik ve sınırlar

- Sunucuda yerleşik TLS yapılandırması yoktur; bağlantı varsayılan olarak HTTP/WS'dir. Parola, anahtarlar ve ekran görüntüleri ağda şifrelenmez. Gerçek okul ağı için HTTPS/WSS (örn. bir ters vekil ile) önerilir.
- Eşleştirme varsayılan olarak kapalıdır ve HTTPS ister; yalnızca yerel testte `ALLOW_INSECURE_PAIRING=1` kullanın.
- Site/uygulama kısıtlama ve ekran kilidi **caydırıcıdır**, yönetici düzeyi engel değildir; teknik bilgisi olan bir öğrenci aşabilir.
- Panel girişi için deneme sınırı yol haritasındadır; uzun ve benzersiz bir parola kullanın.
- Portu (varsayılan 3000) **internete açmayın**.
- Ekran önizlemeleri ve yayın kareleri kayda alınmaz. Veritabanında cihaz/olay kayıtları, ders kayıtları (öğrenci adları), anketler ve USB olayları; sunucuda gönderilen/toplanan dosyalar saklanır. Kişisel veri işleme prosedürlerinizi (KVKK) buna göre düzenleyin.

**Güvenlik açığı bildirimi:** Lütfen herkese açık bir issue yerine GitHub'ın "Report a vulnerability" özelliğini veya [COMMERCIAL.md](COMMERCIAL.md) içindeki iletişim adresini kullanın.

## Lisans

Bu proje **kaynak kodu erişilebilir** (source-available) bir lisansla yayımlanır: [PolyForm Noncommercial 1.0.0](LICENSE).

- **Ücretsiz:** Kâr amacı gütmeyen kullanım; eğitim kurumları, kamu kurumları, öğretmenler ve öğrenciler, kişisel ve araştırma amaçlı kullanım.
- **Ticari lisans gerekir:** Ücretli faaliyet yürüten kuruluşlar (örn. özel kurslar, ticari eğitim firmaları), yazılımı satmak veya ücretli hizmetin parçası yapmak isteyenler.

Ayrıntı ve iletişim: [COMMERCIAL.md](COMMERCIAL.md). Bu lisans OSI tanımına göre "açık kaynak" değildir.

"Labora" adı ve logosu lisansa dahil değildir; izinsiz kullanılamaz.
