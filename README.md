# rtc-fleet

تطبيق إدارة الحجوزات والمستخدمين لـ Road Trip Tourism & Transportation.

## الملفات
- `server.js`: السيرفر (تسجيل الدخول، المستخدمين، الحجوزات).
- `public/index.html`: الواجهة.
- `schema.sql`: الجداول. بتتشغل مرة واحدة في Supabase SQL Editor.

## الإعداد

### 1. Supabase
1. شغّل محتوى `schema.sql` في SQL Editor.
2. من Project Settings > API هات:
   - **Project URL**
   - **service_role** key (سرّي، ما تنشرهوش أبداً)

### 2. Render (Web Service)
- Repository: هذا الريبو
- Build Command: `npm install`
- Start Command: `npm start`
- Environment Variables:

| الاسم | القيمة |
|---|---|
| `SUPABASE_URL` | Project URL |
| `SUPABASE_SERVICE_KEY` | service_role key |
| `SESSION_SECRET` | أي نص طويل عشوائي |
| `BOOTSTRAP_ADMIN_USER` | اليوزر بتاع الأدمن الأول (مثلاً `ahmed`) |
| `BOOTSTRAP_ADMIN_PASSWORD` | باسورد الأدمن الأول |

أول ما السيرفر يشتغل، لو مفيش مستخدمين، بيعمل الأدمن الأول من المتغيرين دول. بعد كده ادخل بيه وضيف الباقي من شاشة المستخدمين.

## الأدوار
- **أدمن:** كل حاجة، بما فيها المستخدمين والحذف.
- **مدير:** يضيف ويعدل الحجوزات.
- **موظف:** يضيف حجوزات.
- **محاسب:** يشوف الحجوزات (بدون تعديل).

## التشغيلات وصفحة السواق
- `public/orders.html`: لوحة التشغيلات وإدخال حجوزات الواتساب (تاب "التشغيلات"). الحجوزات بتتخزن في `app_records` تحت `orders`.
- `public/trip.html`: صفحة السواق على `/trip/<token>` من غير تسجيل دخول. السواق بيصوّر 4 صور للعربية (بتتخزن تحت `orderphotos`) وبيحدّث حالة الرحلة.
- السواقين والعربيات بيتاخدوا من تاب "العربيات والسواقين" في يوميات النقل.

## منع النوم
- `GET /api/health` بيرد 200 لو قاعدة البيانات شغالة.
- `.github/workflows/keep-awake.yml` بيفتحه كل 10 دقايق عشان Render المجاني مايناملش.
