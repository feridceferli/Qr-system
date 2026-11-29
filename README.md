# Masa Menyu

Azərbaycan dilində masa sifarişi, mətbəx paneli və iPhone üçün quraşdırıla bilən veb tətbiq.

## İşə salmaq

Node.js 24 ilə:

```sh
npm ci
ADMIN_PASSWORD='burada-uzun-unikal-sifre' npm start
```

Standart port 3000-dir. Admin paneli `/admin` ünvanındadır. İlk istifadədə
nümunə menyusunu paneldə redaktə edin və masaları yaradın. Hər masanın QR kodunu
SVG kimi endirib çap etmək olar. Paneldən NFC linkini kopyalayıb hər masanın
NFC etiketinə NDEF URL yazısı kimi yazın. Həmin link yalnız həmin masanın
aktiv menyusunu açır.

Müştəri məhsulları seçir və sifarişi göndərir. Paneldə sifarişin masasını,
məhsullarını və qeydini görmək, sifarişi qəbul etmək və hazır olma müddətini
dəyişmək olur. Müştəri səhifəsi açıq olanda vəziyyət avtomatik yenilənir.
Müştəri sifarişi üçündürsə, masanın linkindən istifadə edir. iPhone-da Safari
Paylaş menyusundan **Ana ekrana əlavə et** və **Veb tətbiq kimi aç** seçimləri
ilə tətbiqi quraşdırmaq mümkündür.

## Render

- Runtime: Node.js 24
- Build: `npm ci`
- Start: `npm start`
- Health check: `/api/health`
- `NODE_ENV=production` HTTPS üçün admin kukisini qoruyur.
- `ADMIN_PASSWORD` ən azı 12 simvoldan ibarət gizli dəyərdir. Dəyişdirilməsi köhnə sessiyaları ləğv edir, ayrıca `SESSION_SECRET` quraşdırılmayıbsa.
- QR kodu `PUBLIC_URL` və ya Render-in avtomatik `RENDER_EXTERNAL_URL` dəyərindən yaradılır. Xüsusi domenə keçəndə çap edilmiş kodların linklərini də nəzərə alın.
- Davamlı yaddaş üçün `DATABASE_URL` ilə PostgreSQL qoşun və ya davamlı disk qoşaraq `DATA_DIR` dəyərini həmin diskə yönəldin. Yerli SQLite Render-in disk qoşulmamış servisində yayım və yenidən başlatma zamanı sıfırlana bilər.
