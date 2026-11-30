# Formlar → Telegram

Sitedeki tüm formlar (Asistan demo, AI görünürlük analizi, ajans eşleştirme, Başlayalım) doğrudan Telegram'a değil, bu küçük Cloudflare Worker'a gönderilir. Worker talebi Telegram grubunuza iletir. Böylece Telegram bot anahtarı sitenin kodunda görünmez.

Kurulum yaklaşık 15 dakika sürer. Hepsi ücretsiz.

## 1. Telegram botunu oluşturun

1. Telegram'da **@BotFather** ile sohbet açın, `/newbot` yazın.
2. Bota bir ad ve `_bot` ile biten bir kullanıcı adı verin (örn. `assistune_demo_bot`).
3. BotFather size bir **token** verir (`123456789:AA...` gibi). Bunu kimseyle paylaşmayın, koda ya da GitHub'a yazmayın.

## 2. Taleplerin düşeceği grubu hazırlayın

1. Ekipçe kullanacağınız bir Telegram grubu açın ve botu gruba ekleyin.
2. Grupta herhangi bir mesaj yazın (örn. `merhaba`).
3. Tarayıcıda şu adresi açın (TOKEN yerine kendi token'ınızı yazın):
   `https://api.telegram.org/botTOKEN/getUpdates`
4. Çıkan metinde `"chat":{"id":-100...` kısmındaki sayı grubun **chat id**'sidir. Eksi işaretiyle birlikte not alın.

## 3. Worker'ı oluşturun

1. [dash.cloudflare.com](https://dash.cloudflare.com) adresinde ücretsiz hesap açın.
2. **Workers & Pages → Create → Create Worker** yolunu izleyin. Ad olarak `assistune-form` girin, **Deploy**'a basın.
3. **Edit code**'a tıklayın. İçindeki her şeyi silip bu klasördeki `worker.js` dosyasının tamamını yapıştırın. **Deploy**'a basın.
4. Worker'ın **Settings → Variables and Secrets** bölümüne iki **Secret** ekleyin:
   - `TELEGRAM_BOT_TOKEN` → BotFather'dan aldığınız token
   - `TELEGRAM_CHAT_ID` → 2. adımda bulduğunuz chat id
5. Worker'ın adresini kopyalayın (örn. `https://assistune-form.ADINIZ.workers.dev`).

## 4. Siteye bağlayın

`script.js` dosyasının başındaki satır Worker adresini içerir:

```js
const FORM_ENDPOINT = 'https://assistune-form.ADINIZ.workers.dev';
```

## Worker kodunu güncellemek

`worker.js` değiştiğinde (ör. yeni form eklendiğinde) Cloudflare panelinde **Workers & Pages → assistune-form → Edit code** yolunu izleyin, içeriği bu dosyanın tamamıyla değiştirin ve **Deploy**'a basın. Secrets aynı kalır.

Her form bir `form_type` gönderir, Telegram mesajının başlığı buna göre değişir:

| form_type | Telegram başlığı |
|---|---|
| `asistan_demo` | 🤖 Yeni Asistan demo talebi |
| `ai_analiz` | 🔍 Yeni AI görünürlük analizi talebi |
| `ajans` | 🤝 Yeni ajans eşleştirme talebi |
| `baslayalim` | 🚀 Yeni "Başlayalım" talebi — Seçim: X |

`form_type` göndermeyen eski sayfalar Asistan demo talebi olarak işlenir. Worker her adreste çalışır, yani hem kök adres hem `/api/lead` kabul edilir.

## Güvenlik notları

- Worker yalnızca `assistune.com`, `www.assistune.com` ve yerel önizleme (`localhost:8765`) adreslerinden gelen istekleri kabul eder.
- Formda botları eleyen gizli bir alan var. Bu alanı dolduran istekler Telegram'a iletilmez.
- Zorunlu alanlar ve telefon numarası sunucu tarafında da kontrol edilir. Kullanıcı girdisi Telegram'a gönderilmeden önce HTML olarak kaçışlanır.
- IP başına dakikada 4 istek sınırı var (Worker örneği başına, yaklaşık). Kesin sınır için Cloudflare'de **Rate limiting** kuralı da eklenebilir.
- Form ad ve telefon gibi kişisel veriler topluyor. Telegram'ın sunucuları yurt dışındadır. KVKK aydınlatma metninde bu aktarımın belirtilmesi gerekir (hukukçuya danışın).

## Satış görüşmesi randevuları (`/satis-gorusmesi/`)

Sayfa bu hafta ve gelecek hafta için hafta içi 09:00–17:00 arası 15 dakikalık saatleri gösterir. Ziyaretçi saat seçer, adını, e-postasını ve konuyu yazar. Worker randevuyu kaydeder, kişiye onay e-postası gönderir ve Telegram grubuna bildirim düşer. Bildirimdeki **Google Takvim'e ekle** bağlantısı etkinliği misafirin e-postasıyla hazır açar; kaydedince Meet bağlantısı oluşur ve davet kişiye gider.

Aynı Worker kullanılır, ama üç şey daha gerekir:

### 1. Veritabanı (D1)
1. Cloudflare panelinde **Storage & Databases → D1 → Create database**. Ad: `assistune-randevu`.
2. **Workers & Pages → assistune-form → Settings → Bindings → Add → D1 database**. Variable name: `DB`, veritabanı: `assistune-randevu`.
Tabloyu Worker ilk istekte kendisi oluşturur.

### 2. Spam doğrulaması (Turnstile)
1. Panelde **Turnstile → Add widget**. Hostname: `assistune.com` ve `www.assistune.com`. Mode: **Managed**.
2. **Site key** `script.js` içindeki `TURNSTILE_SITE_KEY` satırına yazılır (herkese açık bir anahtardır).
3. **Secret key** Worker'a Secret olarak eklenir: `TURNSTILE_SECRET`.

### 3. Onay e-postası (Resend, isteğe bağlı)
Kurulmazsa randevular yine çalışır: kişiye e-posta, Telegram bildirimindeki takvim davetini kaydettiğinizde gider. Kurulunca otomatik onay e-postası kendiliğinden başlar.
1. [resend.com](https://resend.com) hesabı açın (ücretsiz plan ayda 3.000 e-posta). **Domains → Add domain → assistune.com**. Verdiği DNS kayıtlarını (SPF/DKIM) alan adınızın DNS paneline ekleyin, doğrulanmasını bekleyin.
2. **API Keys → Create** (izin: Sending access). Worker'a Secret olarak ekleyin: `RESEND_API_KEY`.
3. Worker'a iki düz değişken (Variable) ekleyin:
   - `MAIL_FROM` → `Assistune <info@assistune.com>`
   - `MAIL_REPLY_TO` (isteğe bağlı) → yanıtların düşeceği adres

`DB` ya da `TURNSTILE_SECRET` eksikse randevu formu "Bir sorun oluştu" der, hiçbir kayıt oluşmaz.

### Spama karşı neler var
- Yalnızca assistune.com'dan gelen istekler kabul edilir, IP başına dakikada 4 istek sınırı vardır.
- Gizli tuzak alanı (bot doldurursa sessizce yok sayılır).
- Cloudflare Turnstile: çoğu insan hiçbir şey görmez, şüpheli trafiğe doğrulama çıkar.
- Bir e-posta adresiyle aynı anda yalnızca bir yaklaşan randevu, bir IP'den 24 saatte en fazla 3 randevu.
- Geçici e-posta servisleri (mailinator vb.) ve metinlerde bağlantı kabul edilmez.
- Saat sunucuda tekrar kontrol edilir: geçmiş, hafta sonu, mesai dışı, 1 saatten yakın ya da iki haftadan uzak saatler reddedilir. Aynı saati iki kişi alamaz.
- Onay e-postasında ziyaretçinin yazdığı hiçbir şey (ad, konu) yer almaz. Böylece form başkasına istenmeyen mesaj göndermek için kullanılamaz.

### Bir saati kapatmak veya randevuyu iptal etmek
D1 panelinde **assistune-randevu → Console**:

```sql
-- O saati dolu göster (toplantınız varsa):
INSERT INTO bookings (slot, email, created_at) VALUES ('2026-12-02T10:00', 'blok', 0);
-- Randevuyu iptal et / saati yeniden aç:
DELETE FROM bookings WHERE slot = '2026-12-02T10:00';
```

Saatler Türkiye saatiyle yazılır.
