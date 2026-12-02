# Master Finance AI Worker

این Worker اتصال امن چت Master Finance به OpenAI Responses API را فراهم می‌کند. کلید API فقط به‌صورت Secret در محیط Cloudflare نگهداری می‌شود و هرگز داخل GitHub Pages یا مرورگر قرار نمی‌گیرد.

## کنترل پنل از طریق دستیار
دستیار اکنون یک Command Bus محدود و اعتبارسنجی‌شده دارد. در نسخه فعلی، اقدام‌های مجاز عبارت‌اند از:
- تغییر نماد و تایم‌فریم از فهرست مجاز
- دریافت کندل‌های اخیر یا تاریخچه در بازه‌ای که کاربر در پنل تعیین کرده
- اجرای بک‌تست روی داده‌های بارگذاری‌شده
- به‌روزرسانی داده‌های بازار
- تغییر تم روشن/تاریک و نمایش/پنهان‌سازی پنل کندل
- پیمایش به بخش نمودار، بازار، فارکس/طلا، کندل‌ها، ستاپ، مدیریت معامله و بک‌تست

مدل هوش مصنوعی فقط پیشنهاد اقدام ساختاریافته می‌دهد؛ مرورگر اقدام‌ها را دوباره با allowlist بررسی می‌کند. ترتیب وابستگی‌ها رعایت می‌شود: تغییر نماد/تایم‌فریم، دریافت داده، سپس بک‌تست. سفارش‌گذاری و انتقال وجه در این رابط وجود ندارد.

## فایل‌ها
- `worker.js`: API امن با مسیر `POST /api/chat`
- `wrangler.toml`: تنظیمات استقرار Wrangler

## پیش‌نیاز
- حساب Cloudflare با دسترسی Workers
- کلید API از OpenAI Platform و اعتبار/پرداخت فعال API
- Node.js و npm برای استقرار با Wrangler (یا ساخت Worker از طریق داشبورد Cloudflare)

## روش ساده استقرار از داشبورد Cloudflare
برای شروع نیازی به نصب Node.js نیست:

1. وارد داشبورد Cloudflare شو.
2. از بخش **Workers & Pages** گزینه ساخت Worker را انتخاب کن.
3. یک Worker با نام `master-finance-ai` بساز.
4. گزینه ویرایش کد را باز کن و محتوای کامل فایل `worker.js` همین پوشه را جایگزین کد نمونه کن.
5. Deploy را بزن.
6. وارد Settings → Variables and Secrets شو.
7. این دو متغیر معمولی را اضافه کن:
   - `OPENAI_MODEL` = `gpt-6.2-sol`
   - `ALLOWED_ORIGIN` = `https://alikhosravi7.github.io`
8. یک Secret با نام `OPENAI_API_KEY` بساز و کلید API را مستقیماً در فیلد Secret وارد کن.
9. پس از ذخیره Secret، Worker را مجدداً Deploy کن.

کلید API را در فایل، GitHub، پیام چت یا کد سایت قرار نده. این کلید باید فقط در بخش Secretهای Cloudflare باشد.

## استقرار جایگزین با Wrangler
از پوشه `ai` در ترمینال اجرا کن:

```bash
npm install -g wrangler
wrangler login
wrangler secret put OPENAI_API_KEY
wrangler deploy
```

پس از Deploy، Cloudflare یک آدرس شبیه `https://master-finance-ai.<account>.workers.dev` می‌دهد. آدرس کامل endpoint برابر است با:

```
https://master-finance-ai.<account>.workers.dev/api/chat
```

آن را در پنجره «دستیار هوشمند» سایت، قسمت «تنظیم اتصال» وارد و ذخیره کن.

## تنظیمات اختیاری
- `OPENAI_MODEL`: مدل مورد استفاده. مقدار پیش‌فرض `gpt-6.2-sol` است؛ باید در حساب API شما در دسترس باشد.
- `ALLOWED_ORIGIN`: به‌صورت پیش‌فرض فقط `https://alikhosravi7.github.io` مجاز است. اگر دامنه سفارشی اضافه شد، مقدار را به origin دقیق سایت تغییر بده.

برای تغییر متغیرها در Cloudflare Worker > Settings > Variables and Secrets استفاده کن. کلید `OPENAI_API_KEY` باید از نوع Secret باشد.

## امنیت و محدودیت
- CORS فقط origin مجاز را می‌پذیرد.
- اندازه درخواست، تعداد پیام‌ها و طول هر پیام محدود شده است.
- درخواست به Responses API با `store: false` ارسال می‌شود.
- این Worker در نسخه فعلی احراز هویت کاربر و محدودسازی نرخ توزیع‌شده ندارد. پیش از عمومی‌کردن وسیع سرویس، Cloudflare Rate Limiting و در صورت نیاز احراز هویت اضافه کن.
- مصرف API ممکن است هزینه داشته باشد. سقف مصرف/هشدار هزینه را در حساب API تنظیم کن.
