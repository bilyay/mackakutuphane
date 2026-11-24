# Kurulum ve işletim rehberi

Son güncelleme: 24 Kasım 2026

Uygulama tek bir Node.js sunucusundan oluşur. Veriler, `data/macka.db` adlı tek bir SQLite dosyasında tutulur. Aynı kod hem kütüphanedeki bir bilgisayarda (okul ağı) hem de internetteki bir sunucuda değişiklik yapmadan çalışır.

> **Önemli:** İki ayrı kurulum (örneğin biri okulda, biri internette) **ayrı veritabanlarına** sahip olur; kayıtlar birbirine aktarılmaz. Gerçek kullanımda tek bir kurulumu esas alın:
> - **Yalnızca okul içinden erişim yeterliyse:** kütüphane bilgisayarı kurulumu.
> - **Öğrenciler evden de istek oluşturacaksa:** internet sunucusu kurulumu. Okuldan da aynı adres kullanılır.
>
> Kütüphane bilgisayarındaki kurulum, internet sunucusu kurulana kadar deneme ve eğitim için de kullanılabilir.

## Gereksinim

- **Node.js 22.13 veya üstü** (önerilen: güncel LTS sürümü, https://nodejs.org). Başka bir veritabanı ya da program kurmak gerekmez.

## 1. Kütüphane bilgisayarında (okul ağı)

1. Proje klasörünü bilgisayara kopyalayın (git ile veya zip olarak).
2. `baslat.bat` dosyasına çift tıklayın. İlk çalıştırmada gerekli paket indirilir (internet gerekir) ve `.env` ayar dosyası oluşturulur.
3. Konsolda **ilk yönetici hesabı** ve **geçici şifresi** görünür. Bu şifreyi not edin; ilk girişte yeni şifre belirlemeniz istenir.
4. Tarayıcıda `http://localhost:3000` adresini açın.
5. Okul ağındaki diğer cihazlar, konsolda yazan `http://192.168.x.x:3000` adresini kullanır.
   - Windows ilk çalıştırmada güvenlik duvarı izni sorabilir. **Özel ağlar** için izin verin.
   - Bilgisayarın IP adresinin değişmemesi için okulun BT sorumlusundan bu bilgisayara sabit IP (DHCP rezervasyonu) tanımlamasını isteyin.
6. Konsol penceresi açık kaldığı sürece uygulama çalışır. Kapatmak için pencerede Ctrl+C'ye basın.

**Bilgisayar açılınca otomatik başlatmak için:** Görev Zamanlayıcı'da "Oturum açıldığında" tetikleyicisiyle `baslat.bat` dosyasını çalıştıran bir görev oluşturun. Oturum açılmadan çalışması gerekiyorsa uygulama [NSSM](https://nssm.cc) ile Windows hizmeti olarak kurulabilir.

## 2. İnternet sunucusunda (örnek: Ubuntu VPS)

Bu kurulumda öğrenciler okuldan ve evden aynı adresle erişir. HTTPS zorunludur; aşağıdaki örnekte Caddy, sertifikayı otomatik olarak alır.

```bash
# Node.js LTS kurulumu (NodeSource) ve uygulama kullanıcısı
curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
sudo apt-get install -y nodejs caddy
sudo useradd --system --create-home --home-dir /opt/macka macka
sudo -u macka git clone https://github.com/bilyay/mackakutuphane.git /opt/macka/app
cd /opt/macka/app && sudo -u macka npm ci --omit=dev
sudo -u macka cp .env.example .env
```

`.env` dosyasında şu değerleri değiştirin:

```ini
HOST=127.0.0.1
TRUST_PROXY=1
ADMIN_PASSWORD=          # boş kalırsa geçici şifre günlükte (journalctl) görünür
```

`/etc/systemd/system/macka.service` dosyasını oluşturun:

```ini
[Unit]
Description=Maçka Kütüphane
After=network.target

[Service]
User=macka
WorkingDirectory=/opt/macka/app
ExecStart=/usr/bin/npm start
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`/etc/caddy/Caddyfile` dosyasını düzenleyin (alan adını kendi adresinizle değiştirin):

```
kutuphane.okulunuz.k12.tr {
    reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now macka && sudo systemctl reload caddy
sudo journalctl -u macka -n 30   # ilk yönetici şifresini burada görürsünüz
```

**Hazır barındırma servisleri (Render, Railway vb.):** Bu servislerin ücretsiz planlarında dosya sistemi kalıcı değildir; her yeniden başlatmada veritabanı silinir. Bu servisleri yalnızca **kalıcı disk** eklenebilen bir planla kullanın ve `DATA_DIR` ayarını o diskteki bir klasöre yönlendirin.

## 3. İlk ayarlar (bir kez)

1. Yönetici hesabıyla giriş yapın ve yeni şifrenizi belirleyin.
2. **Ayarlar** bölümünden ödünç süresini, teslim alma süresini (varsayılan 24 saat) ve bekleyen istek sınırını (varsayılan 3) kontrol edin.
3. **Ayarlar → Personel hesapları** bölümünden kütüphane görevlilerini ekleyin.
4. **Kitaplar** bölümünden kitapları ve kopyalarını girin. Barkod boş bırakılırsa `MK-000001` biçiminde otomatik barkod üretilir; bu barkodları etiket olarak kitaplara yapıştırabilirsiniz.
5. **Öğrenciler → CSV ile yükle** bölümünden öğrenci listesini yükleyin (sütunlar: `okul_no;ad_soyad;sinif;sube`). Yüklemenin sonunda geçici şifre listesini indirip öğrencilere dağıtın. Bu liste bir daha gösterilmez.

Denemek için örnek veri yükleyebilirsiniz: `npm run demo-data`. Komut yalnızca katalog boşken çalışır; 15 kitap ile `1001`/`ogrenci1001` ve `1002`/`ogrenci1002` öğrencilerini ekler. Gerçek kullanıma geçmeden önce örnek öğrencileri kapatın.

## 4. Günlük işleyiş

- **Öğrenci uzaktan istek oluşturur:** Kitap 24 saat ayrılır ve **Ödünç masası → Teslim bekleyen istekler** listesinde görünür.
- **Öğrenci kitabı almaya gelir:** Görevli son teslim tarihini kontrol edip **Teslim et**'e basar. Kitap öğrencinin Çantam bölümüne geçer.
- **İsteği olmayan öğrenci:** **Doğrudan ödünç ver** formuna okul numarası ve barkod girilir.
- **İade:** **İade al** alanına barkod okutulur, kitabın durumu seçilir (sağlam, hasarlı, kayıp). Hasarlı ve kayıp kopyalar rafta görünmez.
- **Süresi dolan ayırmalar** her dakika otomatik kapanır ve kopya yeniden rafa döner.
- USB barkod okuyucular klavye gibi çalışır: barkod alanına tıklayıp okutmanız yeterlidir.

## 5. Yedekleme ve geri yükleme

- Sunucu her 24 saatte bir `data/backups/` klasörüne yedek alır ve son 14 yedeği saklar (`.env`: `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`).
- Elle yedek almak için personel panelinde **Ayarlar → Şimdi yedek al**'ı kullanın veya `npm run backup` komutunu çalıştırın.
- Yedekleri **başka bir diske veya buluta** da düzenli olarak kopyalayın. Aynı diskte duran yedek, disk arızasında işe yaramaz.
- **Geri yükleme:**
  1. Sunucuyu durdurun.
  2. `data/macka.db`, `data/macka.db-wal` ve `data/macka.db-shm` dosyalarını başka bir yere taşıyın.
  3. Seçtiğiniz yedeği `data/macka.db` adıyla kopyalayın.
  4. Sunucuyu başlatın.

## 6. Sık karşılaşılan durumlar

| Durum | Çözüm |
|---|---|
| Yönetici şifresi unutuldu | Sunucu bilgisayarında: `npm run reset-password -- admin` (yeni geçici şifre yazdırır) |
| Öğrenci şifresini unuttu | Personel paneli → Öğrenciler → **Şifre sıfırla** |
| "Port 3000 kullanımda" | `.env` dosyasında `PORT=3001` gibi başka bir port yazın |
| Diğer cihazlar bağlanamıyor | Windows güvenlik duvarında Node.js'e izin verin; `.env` dosyasında `HOST=0.0.0.0` olmalı |
| Yeni öğretim yılı | Güncel sınıf listesini CSV ile yeniden yükleyin: kayıtlı numaraların sınıf/şube bilgisi güncellenir, şifreler değişmez. Mezunları **Kapat** ile pasifleştirin |

## 7. Güncelleme

```bash
git pull
npm ci --omit=dev
# sunucuyu yeniden başlatın (Windows: konsolu kapatıp baslat.bat; Linux: sudo systemctl restart macka)
```

Veritabanı yapısı değişirse sunucu açılışta kendini otomatik günceller. Güncellemeden önce yedek almanız önerilir.

## Komutlar

| Komut | Açıklama |
|---|---|
| `npm start` | Sunucuyu başlatır |
| `npm run dev` | Geliştirme: dosya değişince sunucuyu yeniden başlatır |
| `npm test` | API testlerini çalıştırır |
| `npm run demo-data` | Boş veritabanına örnek kitap ve öğrenci ekler |
| `npm run backup` | Anlık yedek alır |
| `npm run reset-password -- <kullanıcı>` | Kullanıcıya yeni geçici şifre verir |
