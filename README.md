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

## Apple Pay və Google Pay

Epoint tacir hesabında hər iki cüzdanı aktivləşdirin və Apple Pay üçün domeni
təsdiqləyin. Render-də `EPOINT_PUBLIC_KEY` və `EPOINT_PRIVATE_KEY` dəyərlərini
əlavə edin. Epoint-də nəticə URL-i kimi saytın
`/api/payment-callback` HTTPS ünvanını qeyd edin. Admin panelində **Ödəniş
ayarları** bölməsindən onlayn ödənişi aktivləşdirin. Seçim sifariş hazır
olandan sonra açılır. Ödəniş üsullarının cihazda görünməsini Epoint
idarə edir. Nağd hesab sorğusunu işçi təsdiqləyir. Onlayn ödəniş yalnız
Epoint-in imzalanmış nəticəsindən sonra ödənilmiş kimi göstərilir.

Canlı ödənişləri aktivləşdirməzdən əvvəl davamlı verilənlər bazası qoşun.
Sifarişlər, ödəniş sorğuları və admin ayarları həmin bazada saxlanılır.

## Kassa, mətbəx və hesabatlar

Admin panelində **İşçi girişləri** bölməsində kassa və mətbəx üçün ayrı
şifrə təyin edin. Kassa `/kassa`, mətbəx `/metbex` ünvanındadır.
Mətbəx sifarişi qəbul edir, hazırlıq müddətini dəyişir və hazır olduğunu
qeyd edir. Kassa sifarişin təqdim edildiyini və nağd ödənişin alındığını
qeyd edə bilər.

Masada ilk sifariş oturuşu açır. Kassa masanı əl ilə də aça bilər.
Müştəri gedəndə kassada **Masanı bağla** seçin. Açıq hesabı olan masa
bağlana bilməz. Hesabatda daxilolmalar ödənişin təsdiqləndiyi vaxta görə
hesablanır. Gün, həftə və ay Bakı vaxtı ilə göstərilir. Həftə bazar ertəsi
başlayır. Adminin ay müqayisəsi cari ayın bu günədək nəticəsini keçən ayın
tam nəticəsi ilə müqayisə edir.

Sifariş tarixçəsi, aylıq hesabatlar və işçi girişləri üçün Render-də
davamlı PostgreSQL bazası (`DATABASE_URL`) və ya davamlı disk lazımdır.
