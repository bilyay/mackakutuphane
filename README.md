# Maçka Kütüphane

Maçka Mesleki ve Teknik Anadolu Lisesi kütüphanesi için bir web uygulaması.

- **Öğrenciler:** Kitapları keşfeder, en fazla üç kitaplık ödünç isteği listesi oluşturur, teslim aldığı kitapları son teslim tarihleriyle izler, okuma listeleri tutar, kitaplara puan ve yorum ekler, okuldaki panel ve kültürel/sanatsal etkinlikleri takip eder.
- **Kütüphane personeli:** Katalog ve kopyaları yönetir, fiziksel teslimi onaylar, iade alır, gecikenleri izler, öğrenci hesaplarını yönetir, okul etkinliklerini duyurur.

## Hızlı başlangıç

**Gereksinim:** Node.js 22.13 veya üstü (https://nodejs.org, LTS sürümü).

- **Windows:** `baslat.bat` dosyasına çift tıklayın.
- **Diğer sistemler:**

  ```bash
  npm install
  npm start
  ```

İlk çalıştırmada konsolda **yönetici kullanıcı adı ve geçici şifre** görünür. Ardından:

- Öğrenci sayfası: `http://localhost:3000`
- Personel paneli: `http://localhost:3000/personel.html`
- Okul ağındaki diğer cihazlar: konsolda yazan `http://192.168.x.x:3000` adresi

Denemek için örnek kitap ve öğrenci yükleyin: `npm run demo-data` (öğrenci `1001` / şifre `ogrenci1001`).

Okul ağında kurulum, internet sunucusunda (HTTPS) kurulum, yedekleme ve sorun giderme için: **[docs/KURULUM.md](docs/KURULUM.md)**.

## Nasıl çalışır?

- **Ödünç iste:** Öğrenci uygun bir kitapta **Ödünç iste**'ye basınca o kitabın bir fiziksel kopyası 24 saatliğine ayrılır. Aynı kopya başka bir öğrenciye ayrılamaz; bu kural sunucuda, veritabanı işlemleriyle uygulanır.
- **Teslim:** Görevli, kitabı teslim ettiğinde panelden **Teslim et**'e basar ve kitap öğrencinin **Çantam** bölümüne geçer. 24 saat içinde teslim alınmayan ayırma otomatik kapanır.
- **İade:** Barkod okutularak alınır. Hasarlı veya kayıp kopyalar rafta görünmez.
- **Hesaplar:** Öğrenciler okul numarası ve şifreyle girer. Hesapları personel tek tek veya CSV ile toplu oluşturur; ilk girişte öğrenciden kendi şifresini belirlemesi istenir.
- **Okul kültürü:** Personel paneller, söyleşiler, konserler, sergiler gibi etkinlikleri **Etkinlikler** bölümünden ekler. Öğrenciler yaklaşan ve geçmiş etkinlikleri görür, **Katılacağım** diyerek ilgisini bildirir. Etkinlik yaklaşınca veya iptal edilince bildirim alır. Personel katılımcı listesini CSV olarak indirebilir.
- **Canlı güncelleme:** Bir öğrenci istek oluşturduğunda, görevli teslim/iade yaptığında, kitap veya etkinlik eklendiğinde açık sayfalar kendiliğinden güncellenir; sayfayı yenilemek gerekmez. Sunucu yalnızca "şu konuda değişiklik var" sinyali gönderir (Server-Sent Events, `/api/live`); her sayfa yeni veriyi kendi yetkisiyle çeker. Arka plandaki sekme, öne gelince güncellenir. Nginx gibi bir vekil sunucu arkasında çalışıyorsa `/api/live` için tamponlama kapalı olmalıdır (uygulama `X-Accel-Buffering: no` başlığını zaten gönderir).
- **Kayıt:** Ödünç, iade, katalog ve hesap işlemleri, işlemi yapan kişi ve zaman bilgisiyle işlem geçmişine yazılır.

## Dosyalar

| Yol | İçerik |
|---|---|
| `server/` | Express sunucusu: API, oturum ve yetki, ödünç kuralları (`library.js`), veritabanı (`db.js`) |
| `public/` | Tarayıcı dosyaları: öğrenci sayfası (`index.html`), giriş (`giris.html`), personel paneli (`personel.html`), `css/`, `js/`, `images/` |
| `scripts/` | Örnek veri, yedek ve şifre sıfırlama komutları |
| `tests/` | API testleri (`npm test`) |
| `data/` | Veritabanı ve yedekler. Git'e eklenmez; düzenli olarak yedekleyin |
| `docs/KURULUM.md` | Kurulum ve işletim rehberi |
| `docs/Sunucu_Kurulum_Yonergesi.pdf` | Okulda kendi sunucumuza üç aşamalı geçiş için yazdırılabilir kontrol listesi |
| `docs/PROJE_KAPSAMI.md` | Gereksinimler, kullanıcılar ve sınırlar |
| `docs/IS_AKISLARI.md` | Ekranlar, süreç adımları ve kayıt modeli |
| `docs/YOL_HARITASI.md` | Geliştirme aşamaları ve tamamlanma ölçütleri |
| `docs/KARARLAR.md` | Ürün ve teknik kararların kaydı |

## Teknik özet

- **Sunucu:** Node.js ve Express. Veritabanı olarak Node'un yerleşik SQLite modülü (`node:sqlite`) kullanılır; derleme gerektiren paket yoktur.
- **Ön yüz:** Derleme adımı olmadan düz HTML, CSS ve JavaScript.
- **Güvenlik:**
  - Şifreler scrypt ile özetlenir.
  - Oturum çerezi `HttpOnly` ve `SameSite=Lax`; HTTPS'te `Secure`.
  - Değişiklik yapan istekler JSON olmalı ve aynı siteden gelmelidir (CSRF koruması).
  - Hatalı girişler sınırlanır; içerik güvenlik politikası (CSP) uygulanır.
  - Tüm yetki kontrolleri sunucuda yapılır.

## Belgeler nasıl güncel tutulur?

- Kapsam veya kullanıcı akışı değişince `docs/PROJE_KAPSAMI.md` ve `docs/IS_AKISLARI.md` güncellenir.
- Teknik ve ürün kararları, tarih ve gerekçeleriyle `docs/KARARLAR.md` dosyasına eklenir.
- İlerleme `docs/YOL_HARITASI.md` dosyasında izlenir.
- Kurulum adımları değişirse `docs/KURULUM.md` güncellenir.
