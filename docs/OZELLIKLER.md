# Labora Özellikleri: Herkesin Anlayacağı Dilde Anlatım

Bu belge, Labora'nın **ne yaptığını** hiç bilgisayar bilgisi olmayan birine anlatır gibi yazılmıştır. Kurulum için ana [README](../README.md) dosyasına bakın.

> Sürüm: v0.7 (erken geliştirme). Yalnızca Windows 10/11 üzerinde denenmiştir.

---

## 1. Labora nedir?

Düşünün ki bir bilgisayar laboratuvarındasınız. 24 öğrenci, 24 bilgisayar. Öğretmen olarak herkesin ekranına bakmak için sırayla dolaşmanız gerekir.

Labora bunu **tek ekrandan** yapmanızı sağlar. Kendi bilgisayarınızdaki bir web sayfasında (öğretmen paneli) tüm öğrenci bilgisayarlarını küçük resimler olarak görürsünüz. Oradan mesaj gönderir, ekranları kilitler, dosya dağıtır, anket yaparsınız.

İnternet gerekmez. Her şey okulun kendi ağında (aynı Wi-Fi veya kablo) çalışır. Bilgiler buluta gitmez.

### Üç parçası var

| Parça | Nerede durur | Ne işe yarar |
|---|---|---|
| **Sunucu** | Öğretmenin bilgisayarında | Beyin gibidir. Her şeyi toplar ve dağıtır. |
| **Panel** | Öğretmenin tarayıcısında | Öğretmenin gördüğü ve tıkladığı ekrandır. |
| **Ajan** | Her öğrenci bilgisayarında | Küçük bir programdır. Ekranı sunucuya gönderir ve öğretmenin komutlarını uygular. |

Basit bir benzetme: sunucu bir telsiz santrali, panel öğretmenin mikrofonu, ajanlar da her öğrencideki telsizlerdir.

### Önemli: Ajan gizli çalışmaz

Öğrencinin bilgisayarında her zaman bir pencere görünür ve başlığında **"Ekran paylaşımı açık"** yazar. Öğrenci ekranının paylaşıldığını bilir. Bu bilinçli bir tercihtir. Öğrencilerinize sistemi önceden anlatın.

---

## 2. Her derste kullanılan temel özellikler

### 2.1 Canlı ekran izleme

- Panelde her öğrenci bilgisayarı için bir **kart** vardır.
- Kartın içinde o bilgisayarın ekranının küçük bir resmi görünür. Resim yaklaşık **2 saniyede bir** yenilenir.
- Bir karta tıklarsanız ekran **büyür**. Büyütünce görüntü daha net ve daha sık yenilenir. Pencereyi kapatınca eski haline döner.
- Kartta bilgisayarın adı ve durumu yazar: **Bağlı** (açık ve ağda) ya da **Çevrimdışı** (kapalı ya da ağda değil).
- Ekran görüntüleri **kaydedilmez**. Yalnızca o anda canlı gösterilir.

> **Adlandırma kuralı (önemli):** Her öğrenci bilgisayarının kimliği (`deviceId`) mutlaka **`LAB-01`, `LAB-02` ... `LAB-24`** biçiminde olmalıdır. Panel 24 yuvalıdır ve yalnızca bu adları kartlarda gösterir. Başka bir adla eklenen bilgisayar bağlanabilir ama laboratuvar ekranında görünmez, yalnızca Cihaz Yönetimi listesinde çıkar. Kimliği öğrenci bilgisayarındaki `agent-config.json` dosyasına ve Cihaz Yönetimi'nde "Cihaz kimliği" alanına aynı yazın.

### 2.2 Bilgisayar seçme ve filtreleme

- Her kartta bir **onay kutusu** vardır. İşaretlediğiniz bilgisayarlara toplu işlem yapabilirsiniz.
- **"Tüm bağlıları seç"** ile hepsini bir tıkla seçersiniz, **"Seçimi temizle"** ile bırakırsınız.
- Üstteki filtreler: **Tümü / Bağlı / Çevrimdışı**. Hangi bilgisayarın açılmadığını hemen görürsünüz.
- Çevrimdışı bilgisayara komut gönderilemez. Komutlar yalnızca **Bağlı** olanlara gider.

### 2.3 Mesaj gönderme

- Tek bilgisayara: kartın **"Mesaj gönder"** düğmesi.
- Seçilenlere: **"Seçilenlere mesaj gönder"** düğmesi.
- Öğrencinin ekranında bir pencere açılır ve mesaj orada görünür.
- Mesaj en fazla **500 karakter** olabilir.
- Mesajın metni veritabanına yazılmaz. Yalnızca "şu cihaza mesaj gitti" bilgisi tutulur.

### 2.4 Ekranı kilitleme ve karartma

Öğrencilerin dikkatini toplamak için kullanılır.

| Düğme | Öğrencinin ekranında ne olur |
|---|---|
| **Kilitle** | Ekran siyah bir katmanla kaplanır, üzerinde "Öğretmeninizi Dinleyiniz" yazar. Tüm monitörler kaplanır. |
| **Karart** | Ekran yazısız, tamamen siyah olur. |
| **Kilidi aç** | Katman kalkar, öğrenci işine döner. |

Güvenlik önlemleri:
- Kilit unutulursa **10 dakika sonra kendiliğinden açılır**.
- Sunucuyla bağlantı koparsa kilit de açılır. Öğrenci kilitte kalmaz.
- Öğrenci Alt+F4 ile kilidi kapatamaz.
- Kilitliyken mesaj gönderirseniz mesaj kilit ekranının üzerinde görünür.

### 2.5 Bilgisayarları kapatma ve yeniden başlatma

| Düğme | Ne yapar |
|---|---|
| **Seçilenleri kapat** | Seçili bilgisayarlar **30 saniye sonra** kapanır. |
| **Seçilenleri yeniden başlat** | Seçili bilgisayarlar 30 saniye sonra yeniden açılır. |
| **Tüm bağlıları kapat** | Ders sonunda hepsini kapatır. |
| **İptal** | Henüz kapanmamış bilgisayarlardaki işlemi geri alır. |

- Her işlemden önce panel size **"Emin misiniz?"** diye sorar.
- Öğrencinin ekranında geri sayım görünür.
- Kapanan bilgisayar uzaktan geri açılamaz. Öğrenciler kaydedilmemiş işlerini kaybedebilir, önce mesajla uyarın.

---

## 3. İsteğe bağlı özellikler

Aşağıdaki özellikler **varsayılan olarak kapalıdır**. Sunucudaki `.env` dosyasında ilgili satırı `1` yaparsanız açılır. Kapalıyken sistem sadece temel özelliklerle çalışır.

### 3.1 Dosya gönderme ve ödev toplama (`FILES_ENABLED=1`)

**Dosya gönderme:** Bir dosyayı tüm bilgisayarlara ya da seçtiklerinize dağıtırsınız.
- Çevrimdışı bilgisayar sonradan açılınca dosyayı kendisi indirir.
- Dosya bozulmadan ulaştı mı diye kontrol edilir (SHA-256 sağlama toplamı).
- İndirme yarıda kalırsa kaldığı yerden devam eder.
- Diskte yer yoksa indirme başlamaz. İsterseniz iptal edebilirsiniz.

**Ödev toplama:** Bir "toplama oturumu" açarsınız (örnek: "Matematik ödevi").
- Öğrenci kendi seçtiği dosyayı gönderir.
- İzin verilen dosya türleri ve boyut sınırı hem sunucuda hem öğrenci tarafında denetlenir. Varsayılan sınır dosya başına 100 MB'tır.
- Toplanan dosyaları **tek bir ZIP** olarak indirirsiniz.
- Bitmiş oturumları **arşive** alıp listeden gizleyebilirsiniz. Dosyalar silinmez, geri getirilebilir.

### 3.2 Öğretmen ekranını yayınlama (`BROADCAST_ENABLED=1`)

- Kendi ekranınızın ya da bir penceresinin görüntüsünü tüm öğrencilere ya da seçtiklerinize gösterirsiniz.
- Öğrencide salt okunur bir pencerede görünür. Öğrenciler sizin bilgisayarınızı **kontrol edemez**.
- Yayın **kaydedilmez**.
- Yayındayken panelin her sayfasında kırmızı **"EKRANINIZ YAYINDA"** uyarısı ve bir durdur düğmesi çıkar. Böylece yayının açık kaldığını unutmazsınız.

### 3.3 Sınıf araçları (`CLASSTOOLS_ENABLED=1`)

Panelde **Sınıf Araçları** menüsü altında dört araç çıkar.

**a) Site ve uygulama engelleme**
- Engellenecek sitenin adını yazarsınız. Ders boyunca (ya da siz kaldırana kadar) öğrenci bilgisayarında açılmaz.
- **31 yapay zekâ sitesi hazır gelir** (ChatGPT, Claude, Gemini, Copilot, Perplexity, DeepSeek, Grok ve benzerleri). Her satırı açıp kapatabilir, kendi sitelerinizi ekleyebilirsiniz.
- Bütün sınıfa ya da yalnızca seçili bilgisayarlara uygulanır.
- **Profil** kaydedebilirsiniz ("Sınav" gibi) ve tek tıkla uygularsınız.
- Panel hangi bilgisayarda kaç engelleme olduğunu gösterir.
- Uygulama (program) engelleme de desteklenir.
- **Sınırı:** Bu bir *caydırıcıdır*, kilit değil. Öğrenciler yönetici olmadığı için ajan yalnızca yerel bir filtre kullanır. Bilinçli bir öğrenci VPN ile ya da ayarı bozarak aşmaya çalışabilir. Sınavlarda gözetim yine de gereklidir.

**b) Rastgele seçim**
- Bağlı bilgisayarlardan birini rastgele seçer.
- "Aynı bilgisayar tekrar seçilmesin" kutusu vardır.
- Seçilen bilgisayara otomatik "Sıra sende!" mesajı gönderebilir.

**c) Anket / oylama**
- Soru yazarsınız, **2 ile 8 arasında seçenek** eklersiniz.
- Tek ya da çoklu seçim, anonim ya da adlı, süreli olabilir.
- Soruya PNG veya JPG görsel ekleyebilirsiniz (dosya seçerek ya da ekran görüntüsü yapıştırarak).
- Öğrencide anket penceresi açılır. Sonuçlar panelde canlı çubuklarla görünür.
- Bir bilgisayar iki kez oy veremez.

**d) USB uyarısı**
- Bir bilgisayara USB bellek takılınca ya da çıkarılınca panelde anında uyarı çıkar (sürücü harfi, etiket, boyut).
- Yalnızca **bildirir**, engellemez.

### 3.4 Cihaz eşleştirme ve onay (`PAIRING_REQUESTS_ENABLED=1`, `PAIRING_ENFORCE=1`)

Kapıdaki görevli gibi düşünün. Her yeni bilgisayarın girmek için izni gerekir.
- Her öğrenci bilgisayarı kendine özel bir anahtarla bağlanır.
- Yeni bilgisayar ekranda bir **kod** gösterir ve panelde **"bekleyen istek"** olarak görünür. Siz **onaylar** ya da **reddedersiniz**.
- **Önemli:** Yeni bilgisayarları bağlamadan önce panelde **Cihaz Yönetimi → Bekleyen eşleştirme istekleri** bölümündeki **"10 dk aç"** düğmesine basın. Rozet "Eşleştirme açık" olur ve eşleştirme penceresi **10 dakikalığına** açılır. Süre dolunca ya da **Kapat** düğmesine basınca "Eşleştirme kapalı" olur ve yeni istekler kabul edilmez.
- İstediğiniz bilgisayarı **engelleyebilir**, çevrimdışı olanı panelden **silebilirsiniz**. Silince anahtarı iptal olur, geçmiş kayıtlar korunur.
- `PAIRING_ENFORCE=1` yaparsanız **yalnızca onaylı** bilgisayarlar bağlanabilir.
- Eşleştirme istekleri güvenli (HTTPS) bağlantı ister. Düz HTTP'de yalnızca yerel deneme için `ALLOW_INSECURE_PAIRING=1` kullanın.

---

## 4. Ders yönetimi

### Ders kaydı ve öğrenci adı
- **"İsim İste"** düğmesiyle dersi başlatırsınız. Her öğrencinin ekranında "Adınızı yazın" penceresi çıkar.
- Böylece hangi bilgisayarda kimin oturduğunu bilirsiniz. Bilgisayar adı yerine öğrenci adı görünür.
- Bir öğrenci adı yanlış yazarsa reddedip yeniden isteyebilirsiniz.
- **"Dersi bitir"** ile ders kapanır.
- Ders kaydını **CSV** (Excel'de açılır) olarak indirebilirsiniz.

### Geçmişi temizleme
Zamanla eski kayıtlar birikir. Panelde şunları yapabilirsiniz:
- Eski kayıtları **arşive almak** (listeden kalkar, silinmez).
- Arşivden **geri getirmek**.
- **Kalıcı silmek**. Önce neyin silineceğini gösteren bir önizleme çıkar.

---

## 5. Hesap ve ayarlar

Panelde **Ayarlar** bölümünden:
- **Öğretmen parolasını değiştirebilirsiniz.**
- **Genel eşleştirme anahtarını yenileyebilirsiniz.**

Parolayı unutursanız sunucu bilgisayarında şu komutla sıfırlanır:

```powershell
cd server
node --env-file=.env scripts/reset-teacher-password.mjs
```

---

## 6. Öğrencinin gördükleri

- Başlığında **"Ekran paylaşımı açık"** yazan küçük bir ajan penceresi.
- Pencerenin üstünde bağlantı durumu (Bağlı / Bağlantı yok).
- Altında gelen mesajların ve komutların günlüğü.
- Kilit sırasında siyah tam ekran katman, kapatma öncesi geri sayım.
- Pencerenin **X** düğmesi ajanı kapatmaz. Ajan her zaman çalışır durumda kalır.
- Bilgisayar açıldığında ajan **kendiliğinden başlar** (kurulumda kayıt edilir).
- Aynı bilgisayarda ajandan yalnızca **bir tane** çalışır.

---

## 7. Güvenlik ve gizlilik: kısaca

- Her şey okulun yerel ağında çalışır. Bulut kullanılmaz.
- Öğretmen girişi olmadan hiçbir yönetim işlemi yapılamaz.
- Her cihazın ayrı anahtarı vardır. Sunucuda anahtarın kendisi değil, yalnızca özeti saklanır.
- Ekranlar ve yayınlar kaydedilmez.
- Panelde yapılan işlemler (kısıtlama, anket, USB, cihaz silme vb.) **olay olarak kayıt altına alınır**. Bu nedenle kişisel verilerin korunması (KVKK) kurallarına uygun davranın.
- Panel parolasını öğrencilerle paylaşmayın.

---

## 8. Neleri yapmaz? (Bilinen sınırlar)

Dürüst olmak gerekirse:

| Konu | Durum |
|---|---|
| **HTTPS / şifreli bağlantı** | Yok. Bağlantı düz HTTP/WS ile yerel ağda çalışır. Parolalar ve ekran görüntüleri ağda şifrelenmez. Gerçek okul ağı için bir ters vekil (HTTPS) önerilir. |
| **Giriş denemesi sınırı** | Yok. Panel girişinde yanlış parola denemesi sınırlanmaz, bu yüzden uzun ve benzersiz bir parola kullanın. |
| **Site/uygulama engelleme** | Caydırıcıdır, kesin engel değildir. |
| **USB engelleme** | Yapmaz, yalnızca haber verir. |
| **Ajanı kapatma** | Teknik bilgisi olan bir öğrenci Görev Yöneticisi ile ajanı kapatabilir. O zaman kart panelde "Çevrimdışı" görünür. |
| **Telefonlar ve tabletler** | Kapsam dışıdır. Yalnızca Windows bilgisayarlar. |
| **Öğrenci hesabı** | Ajan yönetici hakkıyla çalışmaz. |
| **Test durumu** | Yalnızca Windows'ta denenmiştir. Site engellemenin sınır durumları (birden çok bilgisayar, Edge/Firefox, kalabalık laboratuvar) henüz tam denenmedi. |

---

## 9. Hangi özellik nerede açılır? (Hızlı tablo)

| Özellik | Varsayılan | Açmak için (`server/.env`) |
|---|---|---|
| Canlı izleme, mesaj, kilit, kapatma | Açık | Gerek yok |
| Ders kaydı, ayarlar, geçmiş temizleme | Açık | Gerek yok |
| Dosya gönderme ve toplama | Kapalı | `FILES_ENABLED=1` |
| Ekran yayını | Kapalı | `BROADCAST_ENABLED=1` |
| Sınıf araçları (engelleme, anket, USB, rastgele seçim) | Kapalı | `CLASSTOOLS_ENABLED=1` |
| Cihaz eşleştirme istekleri | Kapalı | `PAIRING_REQUESTS_ENABLED=1` |
| Yalnızca onaylı cihazlar | Kapalı | `PAIRING_ENFORCE=1` |

Ayarı değiştirdikten sonra sunucuyu yeniden başlatın.

---

## 10. Örnek bir ders akışı

1. **Ders başı:** Panele girin. "Bağlı" filtresiyle kaç bilgisayar hazır görün. "İsim İste" ile öğrenci adlarını toplayın.
2. **Anlatım:** "Tüm bağlıları seç", ardından **Kilitle**. Anlatım bitince **Kilidi aç**. İsterseniz kendi ekranınızı **yayınlayın**.
3. **Uygulama:** Kartlardan ekranları izleyin. Birine tek mesaj gönderin. Gerekirse **yapay zekâ sitelerini** engelleyin.
4. **Kontrol:** **Anket** açın ya da **Rastgele seçim** ile birini kaldırın.
5. **Ödev:** **Toplama oturumu** açın, öğrenciler dosyalarını göndersin. ZIP olarak indirin.
6. **Ders sonu:** "Kaydetme" uyarısı gönderin. **Dersi bitir**, CSV'yi indirin. Sonra **Tüm bağlıları kapat**. Yanlışlık olursa 30 saniye içinde **İptal**.
