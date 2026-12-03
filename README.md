<p align="center">
  <img src="docs/img/LaboraGenel.png" alt="Labora Sınıf Yönetim Sistemi" width="420">
</p>

# Labora — Sınıf Yönetim Sistemi

Bilgisayar laboratuvarlarında öğretmenin öğrenci ekranlarını izlemesini, ekranını yayınlamasını ve sınıfı tek bir web panelinden yönetmesini sağlayan, **yerel ağda çalışan** bir sınıf yönetim sistemidir.

> **Durum:** Erken geliştirme sürümü (v0.7). Yalnızca ayrılmış, güvenilir bir laboratuvar ağında kullanın. Bkz. [Güvenlik ve sınırlar](#güvenlik-ve-sınırlar).

## Şeffaflık ilkesi

Öğrenci tarafındaki ajan **gizli çalışmaz**: pencere başlığında "Ekran paylaşımı açık" yazar ve kullanıcı ekranının paylaşıldığını her zaman görür. Sistemi yalnızca ders amacıyla, okul yönetiminin izniyle kullanın ve öğrencileri önceden bilgilendirin.

## Özellikler

Her özelliğin sade bir dille, adım adım anlatımı için: **[docs/OZELLIKLER.md](docs/OZELLIKLER.md)**

Öğretmen paneli adım adım kullanım kılavuzu (PDF): **[docs/Labora_Kullanim_Kilavuzu_v0.7.pdf](docs/Labora_Kullanim_Kilavuzu_v0.7.pdf)**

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

**Desteklenen ortam:** Yalnızca Windows 10/11 üzerinde denenmiştir. Öğrenci ajanı Windows'a özgüdür (WinForms, `shutdown.exe`). Kurulum betikleri de Windows içindir. Sunucu Node.js ve PostgreSQL ile başka sistemlerde çalışabilir ama test edilmemiştir ve desteklenmez.

### Adım adım kurulum (sıfırdan başlayanlar için)

Kurulum iki bölümdür: **öğretmen bilgisayarı** (sunucu + panel) ve **öğrenci bilgisayarları** (ajan). Hepsi aynı yerel ağda (aynı Wi-Fi/LAN) olmalıdır.

**1. Öğretmen bilgisayarına gerekli programları kurun**

| Program | Nereden | Not |
|---|---|---|
| Node.js (LTS, 20 veya üzeri) | https://nodejs.org | Varsayılan ayarlarla kurun. Kontrol: `node -v` |
| PostgreSQL | https://www.postgresql.org/download/windows/ | Kurulum sırasında `postgres` kullanıcısı için bir **parola** belirleyin ve unutmayın. Port `5432` kalsın. |
| Git (isteğe bağlı) | https://git-scm.com | Depoyu `git clone` ile indirmek için. Yoksa GitHub'dan ZIP indirin. |
| .NET SDK (yalnızca ajanı derleyen bilgisayarda) | https://dotnet.microsoft.com/download | Öğrenci bilgisayarlarına SDK gerekmez, derlenmiş paket yeterlidir. |

**2. Projeyi indirin**

```powershell
git clone https://github.com/kaeii12/labora.git
cd labora
```

(Depo özelse, GitHub'da **Code > Download ZIP** ile indirip bir klasöre çıkarabilirsiniz.)

**3. Boş veritabanını oluşturun**

PowerShell'de (`postgres` parolasını soracaktır):

```powershell
psql -U postgres -h 127.0.0.1 -c "CREATE DATABASE sinif_yonetim;"
```

`psql` tanınmıyorsa PostgreSQL'in `bin` klasörünü (örn. `C:\Program Files\PostgreSQL\16\bin`) PATH'e ekleyin ya da Başlat menüsündeki **SQL Shell (psql)** uygulamasını açıp `CREATE DATABASE sinif_yonetim;` yazın. Tabloları sunucu ilk açılışta kendisi oluşturur.

**4. `.env` dosyasını hazırlayın**

```powershell
cd server
Copy-Item .env.example .env
notepad .env
```

En az şu üç satırı değiştirin:

| Satır | Ne yazılmalı |
|---|---|
| `DATABASE_URL` | `postgresql://postgres:PAROLANIZ@127.0.0.1:5432/sinif_yonetim` içindeki `PAROLANIZ` yerine 1. adımda belirlediğiniz PostgreSQL parolası |
| `TEACHER_PASSWORD` | Panele girişte kullanacağınız, en az 16 karakterlik uzun bir parola |
| `AGENT_PAIRING_KEY` | En az 20 karakterlik rastgele anahtar. Üretmek için: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

Parolanızda `@ : / #` gibi özel karakterler varsa `DATABASE_URL` içinde sorun çıkarabilir; başlangıçta harf ve rakamlardan oluşan bir veritabanı parolası kullanın.

**5. Paneli derleyip sunucuyu başlatın**

```powershell
npm install
cd ..\web
npm install
npm run build
cd ..\server
npm start
```

Tarayıcıda `http://localhost:3000` adresini açın; `TEACHER_USER` (varsayılan `ogretmen`) ve `TEACHER_PASSWORD` ile giriş yapın.

**6. Güvenlik duvarında portu açın (öğrenci bilgisayarları bağlanabilsin diye)**

Yönetici PowerShell'de:

```powershell
New-NetFirewallRule -DisplayName "Labora" -Direction Inbound -Protocol TCP -LocalPort 3000 -Profile Private -Action Allow
```

Öğretmen bilgisayarının IP adresini `ipconfig` ile öğrenin (örn. `192.168.1.10`). Bu adresi öğretmen bilgisayarında sabit tutmanız (router'dan DHCP rezervasyonu) önerilir.

**7. Öğrenci ajanını hazırlayın ve kurun**

1. Öğretmen bilgisayarında `agent` klasöründe `agent-config.example.json` dosyasını `agent-config.json` olarak kopyalayın.
2. İçinde `serverUrl` değerini `ws://ÖĞRETMEN-IP:3000/ws/agent`, `pairingKey` değerini `.env` içindeki `AGENT_PAIRING_KEY` ile **aynı** olacak şekilde yazın. `deviceId` ve `displayName` değerlerini her bilgisayar için benzersiz yapın. **`deviceId` mutlaka `LAB-01`, `LAB-02` ... `LAB-24` biçiminde olmalıdır** (büyük harf, tire, iki haneli sayı). Panelin laboratuvar ekranı 24 yuvalıdır ve yalnızca bu adları gösterir; başka bir adla (örn. `PC-5`, `sinif-a`) kaydedilen bilgisayar bağlanır ama laboratuvar ekranında görünmez, yalnızca Cihaz Yönetimi listesinde yer alır.
3. Ajanı derleyin (`kurulum\OGRETMEN_PC_HAZIRLA.bat` bunu yapar ve `OgrenciPaketi` klasörünü üretir) ve paketi öğrenci bilgisayarlarına taşıyın.
4. Öğrenci bilgisayarında `OGRENCI_KUR.bat` dosyasını **yönetici olarak** çalıştırın. Ajan her oturum açılışında otomatik başlar.
5. **Eşleştirme istekleri açıksa** (`PAIRING_REQUESTS_ENABLED=1`): öğrenci bilgisayarlarını bağlamadan önce panelde **Cihaz Yönetimi → Bekleyen eşleştirme istekleri** bölümündeki **"10 dk aç"** düğmesine basın. Rozet "Eşleştirme açık" olur ve 10 dakika boyunca yeni bilgisayarlar istek gönderebilir. Gelen isteği **Onayla** ile kabul edin. Süre dolunca eşleştirme kapanır; gerekirse düğmeye yeniden basın. Pencere kapalıyken gelen yeni istekler kabul edilmez.
6. Panelde bilgisayarın listede göründüğünü kontrol edin.

**Sık karşılaşılan sorunlar**

| Belirti | Olası neden / çözüm |
|---|---|
| `npm start` "DATABASE_URL" veya bağlantı hatası veriyor | PostgreSQL servisi çalışmıyor, parola yanlış ya da `sinif_yonetim` veritabanı oluşturulmamış. |
| `node` veya `npm` tanınmıyor | Node.js kurulumundan sonra PowerShell'i kapatıp yeniden açın. |
| `EADDRINUSE` / port 3000 dolu | Başka bir program 3000'i kullanıyor; `.env` içinde `PORT` değerini değiştirin (güvenlik duvarı kuralını da güncelleyin). |
| Öğrenci bilgisayarı panelde görünmüyor | IP adresi veya `pairingKey` yanlış, güvenlik duvarı portu engelliyor ya da bilgisayarlar farklı ağlarda. Öğrenci bilgisayarından `http://ÖĞRETMEN-IP:3000` adresini tarayıcıda açmayı deneyin. |
| Panele giriş yapılamıyor | `TEACHER_USER` / `TEACHER_PASSWORD` değerlerini `.env` içinde kontrol edin. Unutulduysa: `node --env-file=.env scripts/reset-teacher-password.mjs` |

Aşağıdaki bölümler aynı adımların kısa özeti ve betik seçenekleridir.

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
