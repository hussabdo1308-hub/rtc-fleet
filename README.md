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
