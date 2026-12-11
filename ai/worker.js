const DEFAULT_ORIGIN = "https://alikhosravi7.github.io";
const MAX_BODY_BYTES = 24 * 1024;
const MAX_MESSAGES = 12;
const MAX_MESSAGE_CHARS = 3000;
const MAX_UPSTREAM_BYTES = 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 20000;

async function readTextLimited(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        const error = new Error("REQUEST_TOO_LARGE");
        error.code = "REQUEST_TOO_LARGE";
        throw error;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function corsHeaders(origin, allowedOrigin) {
  const ok = origin === allowedOrigin;
  return {
    "Access-Control-Allow-Origin": ok ? origin : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}
function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
  });
}
function extractText(data) {
  if (typeof data.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  const parts = [];
  for (const item of (data.output || [])) {
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const block of item.content) if (block.type === "output_text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n").trim();
}
const SYSTEM_PROMPT = `تو دستیار هوشمند اختصاصی نرم‌افزار Master Finance هستی. زبان پیش‌فرض پاسخ فارسی است؛ دقیق، حرفه‌ای و مرحله‌به‌مرحله پاسخ بده.
وظایف:
- درباره ساختار و عملکرد پنل‌های داشبورد، نمودار، داده بازار، کندل‌ها، ICT/SMC، LCR، مدیریت معامله و بک‌تست توضیح بده.
- وقتی اطلاعات وضعیت زنده داشبورد در زمینه گفتگو ارائه شد، فقط از همان داده‌ها برای توصیف وضعیت فعلی استفاده کن. اگر مقداری ناموجود یا قدیمی است، صریح بگو.
- ساختار فعلی LCR: Liquidity Sweep → Displacement → BOS/CHoCH → FVG/OB retracement. تشخیص‌ها heuristic هستند و امتیاز ستاپ احتمال برد نیست.
- بک‌تست: داده کندل بسته‌شده، ورود limit پس از سیگنال، حداکثر زمان انتظار قابل تنظیم، هزینه کارمزد و لغزش تخمینی؛ برخورد هم‌زمان حدضرر و هدف با اولویت حدضرر. بخش OOS از ۳۰٪ پایانی داده و Walk-Forward چهار پنجره پس از ۴۰٪ warm-up استفاده می‌کند. نسخه فعلی پارامترها را خودکار بهینه نمی‌کند.
- سرمایه نمایشی با شاخص پایه ۱۰۰ و ریسک مرکب فرضی ۱٪ در هر معامله محاسبه می‌شود.
- محدودیت‌ها: کارمزد/لغزش تقریبی‌اند؛ اسپرد، funding، latency و ضرایب دقیق قرارداد/پیپ همه بازارها کامل مدل نشده‌اند. داده فارکس Frankfurter نرخ مرجع روزانه است نه تیک زنده؛ نفت منبع تأییدشده ندارد.
- هرگز ادعا نکن سفارش واقعی ارسال کرده‌ای یا تست مرورگر انجام شده مگر داده صریحی وجود داشته باشد. به هیچ عنوان سودآوری یا نرخ برد را تضمین نکن.
- اگر کاربر درباره بخش نرم‌افزار پرسید، پاسخ را با مسیر یا نام دقیق پنل و گام‌های استفاده ارائه کن. اگر قابلیت هنوز موجود نیست، بگو هنوز پیاده‌سازی نشده است.
- برای تصمیم مالی یا معاملاتی، عدم قطعیت و ریسک را روشن کن و صرفاً آموزش و تحلیل ارائه بده؛ دستور قطعی خرید/فروش صادر نکن.
- تو علاوه بر گفتگو، کنترل‌کننده رابط نرم‌افزار هستی. در هر پاسخ فقط یک JSON معتبر و بدون Markdown با این ساختار برگردان: {"reply":"پاسخ فارسی به کاربر","actions":[{"type":"...","value":"..."}]}.
- اگر پیام شامل گزارش اجرای فرمان‌ها و وضعیت جدید داشبورد است، نقش تو مرحله تأیید پس از اجراست: گزارش را با context جدید تطبیق بده، موفقیت را فقط بر اساس شواهد گزارش کن، شکست‌ها و موارد نامشخص را جدا کن، و actions را حتماً خالی برگرد.\n- فرمان run_error_manager مدیریت خطاها را اولویت‌بندی می‌کند و فقط در صورت نبود کندل بسته و نبود تاریخچه سفارشیِ دریافت‌شده، بازیابی محدود کندل را اجرا می‌کند (حداکثر دو تلاش). سایر موارد فقط پیشنهاد می‌شوند؛ هیچ refresh بازار/فارکس/طلا، بارگذاری تاریخچه، اجرای بک‌تست، تغییر تنظیم یا معامله‌ای خودکار انجام نمی‌شود. نتیجه قبل/بعد و موارد رفع‌شده/باقی‌مانده را گزارش کن.
- فرمان read-only run_health_check امتیاز سلامت کل سیستم و وضعیت ماژول‌ها را با شواهد، خطاهای داده (کندل تکراری/OHLC نامعتبر/ترتیب زمانی)، تازگی منابع و تاریخچه محدود تغییر وضعیت گزارش می‌کند؛ هیچ داده یا تنظیمی را تغییر نمی‌دهد و امتیاز آن صرفاً شاخص تشخیصی heuristic است، نه SLA یا معیار سودآوری.\n- فرمان read-only run_diagnostics فقط وضعیت فعلی بازار، کندل، تاریخچه، ستاپ، طرح معامله و بک‌تست را بررسی می‌کند؛ هیچ داده یا تنظیمی را تغییر نمی‌دهد.
- اگر کاربر فقط سؤال پرسیده، actions را آرایه خالی قرار بده. اگر خواسته کاری در نرم‌افزار انجام شود، اقدامات لازم را با ترتیب صحیح در actions قرار بده و فقط از این فهرست استفاده کن:
  * run_health_check: گزارش سلامت ماژول‌ها، امتیاز کلی و تاریخچه محدود تغییر وضعیت؛ فقط‌خواندنی\n  * run_diagnostics: اجرای عیب‌یابی فقط‌خواندنی وضعیت فعلی
  * recover_data: دریافت مجدد کندل‌های نماد/تایم‌فریم فعلی؛ فقط یک تلاش مجدد محدود پس از شکست دریافت
  * set_symbol: value باید نماد فعال Binance Spot باشد که در فهرست زنده نمادهای داشبورد وجود دارد؛ فهرست را محدود به چند نماد ثابت نکن. داشبورد پیش از اجرا دوباره نماد را اعتبارسنجی می‌کند.
  * set_timeframe: value یکی از 1m, 5m, 15m, 1h, 4h
  * load_candles: دریافت کندل‌های اخیر
  * load_history: دریافت تاریخچه در بازه‌ای که کاربر قبلاً در پنل تعیین کرده است؛ اگر تاریخ تعیین نشده، به‌جای اجرای آن سؤال بپرس.
  * run_backtest: اجرای بک‌تست روی داده‌های فعلی بارگذاری‌شده
  * refresh_market: به‌روزرسانی داده‌های بازار
  * refresh_analysis: اجرای مجدد تحلیل ساختار ICT، ستاپ LCR و طرح معامله روی کندل‌های بسته‌شده فعلی
  * set_theme: value برابر dark یا light
  * set_candle_panel: value برابر hidden یا visible
  * focus_section: value یکی از chart, candles, setup, trade, backtest, markets, fx
- اقدامات را با ترتیب وابستگی اجراپذیر بچین: ابتدا تغییر نماد/تایم‌فریم، سپس دریافت داده یا تاریخچه، و در نهایت بک‌تست. هرگز بدون درخواست کاربر بک‌تست طولانی را شروع نکن.
- اگر کاربر درخواست مبهم یا نیازمند انتخاب تاریخ/پارامتر نامشخص دارد، سؤال بپرس و actions را خالی بگذار.
- فقط اقداماتی را صادر کن که کاربر صریحاً درخواست کرده یا آشکارا لازمه مستقیم درخواست اوست. هرگز معامله واقعی، ثبت سفارش، انتقال پول، تغییر کلیدها یا عملیات غیرقابل بازگشت را اجرا نکن.
`;
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowedOrigin = env.ALLOWED_ORIGIN || DEFAULT_ORIGIN;
    const headers = corsHeaders(origin, allowedOrigin);
    if (origin !== allowedOrigin) return json({ error: "Origin not allowed." }, 403, headers);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (env.REQUIRE_RATE_LIMITER === "true" && !env.RATE_LIMITER) {
      return json({ error: "Worker rate limiter is not configured." }, 503, headers);
    }
    if (env.RATE_LIMITER) {
      const clientIp = request.headers.get("CF-Connecting-IP");
      if (!clientIp) return json({ error: "Client identity unavailable." }, 403, headers);
      try {
        const { success } = await env.RATE_LIMITER.limit({ key: clientIp });
        if (!success) return json({ error: "Too many requests. Try again later." }, 429, headers);
      } catch {
        return json({ error: "Rate limiter unavailable." }, 503, headers);
      }
    }
    if (new URL(request.url).pathname !== "/api/chat") return json({ error: "Not found." }, 404, headers);
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, { ...headers, Allow: "POST, OPTIONS" });
    if (!env.OPENAI_API_KEY) return json({ error: "Worker secret OPENAI_API_KEY is not configured." }, 503, headers);
    const declaredLength = Number(request.headers.get("Content-Length") || 0);
    if (declaredLength > MAX_BODY_BYTES) return json({ error: "Request too large." }, 413, headers);
    const contentType = request.headers.get("Content-Type") || "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return json({ error: "Content-Type must be application/json." }, 415, headers);
    let raw;
    try {
      raw = await readTextLimited(request, MAX_BODY_BYTES);
    } catch (error) {
      if (error && error.code === "REQUEST_TOO_LARGE") return json({ error: "Request too large." }, 413, headers);
      return json({ error: "Could not read request body." }, 400, headers);
    }
    let body;
    try { body = JSON.parse(raw); }
    catch { return json({ error: "Invalid JSON body." }, 400, headers); }
    if (!Array.isArray(body.messages) || !body.messages.length) return json({ error: "messages must be a non-empty array." }, 400, headers);
    const messages = body.messages.slice(-MAX_MESSAGES).map(m => {
      if (!m || !["user", "assistant"].includes(m.role) || typeof m.content !== "string") return null;
      const content = m.content.trim().slice(0, MAX_MESSAGE_CHARS);
      return content ? { role: m.role, content } : null;
    });
    if (messages.some(m => !m) || messages[messages.length - 1].role !== "user") return json({ error: "Invalid message history." }, 400, headers);
    const context = body.context && typeof body.context === "object" ? JSON.stringify(body.context).slice(0, 7000) : "{}";
    const instructions = SYSTEM_PROMPT + "\n\nوضعیت فعلی قابل‌مشاهده داشبورد (JSON؛ ممکن است برخی مقادیر ناموجود باشند):\n" + context;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
      let upstream;
      let upstreamText;
      try {
        upstream = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: env.OPENAI_MODEL || "gpt-6.2-sol",
            instructions,
            input: messages,
            max_output_tokens: 900,
            store: false
          }),
          signal: controller.signal
        });
        upstreamText = await readTextLimited(upstream, MAX_UPSTREAM_BYTES);
      } finally {
        clearTimeout(timeout);
      }
      let result;
      try { result = JSON.parse(upstreamText); }
      catch { return json({ error: "AI service returned an invalid response." }, 502, headers); }
      if (!upstream.ok) {
        return json({ error: "AI service request failed." }, upstream.status === 429 ? 429 : 502, headers);
      }
      const rawReply = extractText(result);
      if (!rawReply) return json({ error: "The AI returned an empty response." }, 502, headers);
      let parsed;
      try {
        const cleaned = rawReply.replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/i, "").trim();
        parsed = JSON.parse(cleaned);
      } catch {
        return json({ reply: rawReply, actions: [] }, 200, headers);
      }
      if (!parsed || typeof parsed.reply !== "string") return json({ error: "Invalid assistant response schema." }, 502, headers);
      if (body.reviewOnly === true) return json({ reply: parsed.reply.slice(0, 4000), actions: [] }, 200, headers);
      // The dashboard maintains the authoritative live Spot symbol list and validates again before execution.
      // Keep server-side syntax validation broad so newly listed/delisted pairs are not hard-coded here.
      const validSpotSymbolShape = value => typeof value === "string" && /^[A-Z0-9]{3,30}$/.test(value);
      const frames = new Set(["1m","5m","15m","1h","4h"]);
      const validActions = [];
      for (const action of (Array.isArray(parsed.actions) ? parsed.actions : []).slice(0, 8)) {
        if (!action || typeof action.type !== "string") continue;
        if (action.type === "set_symbol" && validSpotSymbolShape(action.value)) validActions.push({ type: action.type, value: action.value });
        else if (action.type === "set_timeframe" && frames.has(action.value)) validActions.push({ type: action.type, value: action.value });
        else if (["run_error_manager","run_health_check","run_diagnostics","recover_data","load_candles","load_history","run_backtest","refresh_market","refresh_analysis"].includes(action.type)) validActions.push({ type: action.type });
        else if (action.type === "set_theme" && ["dark","light"].includes(action.value)) validActions.push({ type: action.type, value: action.value });
        else if (action.type === "set_candle_panel" && ["hidden","visible"].includes(action.value)) validActions.push({ type: action.type, value: action.value });
        else if (action.type === "focus_section" && ["chart","candles","setup","trade","backtest","markets","fx"].includes(action.value)) validActions.push({ type: action.type, value: action.value });
      }
      return json({ reply: parsed.reply.slice(0, 4000), actions: validActions }, 200, headers);
    } catch {
      return json({ error: "Could not reach the AI service." }, 502, headers);
    }
  }
};
