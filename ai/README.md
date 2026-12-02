# Master Finance AI Worker

این Worker اتصال امن چت Master Finance به OpenAI Responses API را فراهم می‌کند. کلید API فقط به‌صورت Secret در محیط Cloudflare نگهداری می‌شود و هرگز داخل GitHub Pages یا مرورگر قرار نمی‌گیرد.

## فایل‌ها
- `worker.js`: API امن با مسیر `POST /api/chat`
- `wrangler.toml`: تنظیمات استقرار Wrangler

## پیش‌نیاز
- حساب Cloudflare با دسترسی Workers
- کلید API از OpenAI Platform و اعتبار/پرداخت فعال API
- Node.js و npm برای استقرار با Wrangler (یا ساخت Worker از طریق داشبورد Cloudflare)

## استقرار با Wrangler
از پوشه `ai` در ترمینال اجرا کن:

```bash
npm install -g wrangler
wrangler login
wrangler secret put OPENAI_API_KEY
wrangler deploy
```

هنگام درخواست، کلید API را در ترمینال وارد کن؛ آن را در فایل، GitHub، پیام چت یا کد سایت قرار نده.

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
