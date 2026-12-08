/**
 * Assistune lead endpoint -> Telegram
 *
 * Cloudflare Worker. Every form on assistune.com posts here (one endpoint,
 * a `form_type` field tells them apart) and the Worker forwards the request
 * to a Telegram chat. Secrets are set in the Cloudflare dashboard, not here:
 *   TELEGRAM_BOT_TOKEN  (Secret)  token from @BotFather
 *   TELEGRAM_CHAT_ID    (Secret)  the chat/group id that receives the requests
 *
 * Accepted at any path, so both the root URL and /api/lead work.
 *
 * Sales meetings (/satis-gorusmesi/) use two more routes on the same Worker:
 *   GET  /slots                          -> booked slot ids for this + next week
 *   POST (form_type: "satis_gorusmesi")  -> book one 15-minute slot
 * They need extra bindings (see README.md, "Satış görüşmesi randevuları"):
 *   DB                (D1 binding)  bookings, one row per slot
 *   TURNSTILE_SECRET  (Secret)      Cloudflare Turnstile secret key
 *   RESEND_API_KEY    (Secret)      optional: sends the confirmation e-mail
 *   MAIL_FROM         (Variable)    optional: e.g. Assistune <info@assistune.com>
 */

const ALLOWED_ORIGINS = [
    'https://assistune.com',
    'https://www.assistune.com',
    // Local preview (ruby -run -e httpd . -p 8765)
    'http://localhost:8765',
    'http://127.0.0.1:8765',
];

// Best-effort rate limit per Worker instance: N requests per IP per window.
// For a hard limit add a Cloudflare "Rate limiting" rule as well.
const RATE_LIMIT = 4;
const RATE_WINDOW_MS = 60 * 1000;
const hits = new Map();

const FORM_TYPES = {
    asistan_demo: { title: '🤖 Yeni Asistan demo talebi', required: ['name', 'phone'] },
    ai_analiz: { title: '🔍 Yeni AI görünürlük analizi talebi', required: ['name', 'phone', 'organization', 'city'] },
    ajans: { title: '🤝 Yeni ajans eşleştirme talebi', required: ['name', 'phone', 'organization', 'city', 'org_type'] },
    baslayalim: { title: '🚀 Yeni "Başlayalım" talebi', required: ['name', 'phone', 'organization', 'city', 'service'] },
};

// Field -> [max length, Telegram label]. Order = order in the message.
const FIELDS = {
    name: [100, '👤 Ad'],
    phone: [30, '📞 Tel'],
    organization: [120, '🏥 İşletme'],
    city: [60, '📍 Şehir'],
    service: [40, '🧭 Seçim'],
    role: [60, '🧑‍⚕️ Rol'],
    instagram: [60, '📸 Instagram'],
    web: [200, '🌐 Web/Instagram'],
    org_type: [40, '🏷 Kurum tipi'],
    org_age: [40, '📅 Kuruluş'],
    budget: [40, '💰 Aylık bütçe'],
    has_agency: [10, '🤝 Ajansla çalışıyor mu'],
    message: [1000, '📝 Not'],
};

const META = { page: 300, utm_source: 100, utm_medium: 100, utm_campaign: 150, utm_content: 150, utm_term: 150 };

export default {
    async fetch(request, env) {
        const origin = request.headers.get('Origin') || '';
        const allowed = ALLOWED_ORIGINS.includes(origin);
        const cors = allowed ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
            'Access-Control-Max-Age': '86400',
            'Vary': 'Origin',
        } : {};

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: allowed ? 204 : 403, headers: cors });
        }
        if (!allowed) {
            return json({ ok: false, error: 'forbidden' }, 403, cors);
        }
        if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/slots')) {
            return listSlots(env, cors);
        }
        if (request.method !== 'POST') {
            return json({ ok: false, error: 'method_not_allowed' }, 405, cors);
        }

        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        if (isRateLimited(ip)) {
            return json({ ok: false, error: 'rate_limited' }, 429, cors);
        }

        let body;
        try {
            body = await request.json();
        } catch {
            return json({ ok: false, error: 'bad_json' }, 400, cors);
        }
        if (!body || typeof body !== 'object') {
            return json({ ok: false, error: 'bad_json' }, 400, cors);
        }

        // Honeypot: bots fill the hidden "website" field. Pretend success.
        if (typeof body.website === 'string' && body.website.trim() !== '') {
            return json({ ok: true }, 200, cors);
        }

        if (body.form_type === 'satis_gorusmesi') {
            return bookMeeting(body, ip, env, cors);
        }

        // Older cached pages send no form_type: they are the Asistan demo form.
        const type = FORM_TYPES[body.form_type] ? body.form_type : 'asistan_demo';
        const spec = FORM_TYPES[type];

        const clean = {};
        for (const [key, [max]] of Object.entries(FIELDS)) clean[key] = str(body[key], max);
        const meta = {};
        for (const [key, max] of Object.entries(META)) meta[key] = str(body[key], max);

        if (spec.required.some((key) => !clean[key])) {
            return json({ ok: false, error: 'missing_fields' }, 400, cors);
        }
        if (!isValidPhone(clean.phone)) {
            return json({ ok: false, error: 'bad_phone' }, 400, cors);
        }
        if (body.consent !== true && body.consent !== 'on' && body.consent !== undefined) {
            return json({ ok: false, error: 'no_consent' }, 400, cors);
        }

        if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
            return json({ ok: false, error: 'not_configured' }, 500, cors);
        }

        const title = type === 'baslayalim' && clean.service
            ? `${spec.title} — Seçim: ${clean.service}`
            : spec.title;

        const lines = [`<b>${esc(title)}</b>`, ''];
        for (const [key, [, label]] of Object.entries(FIELDS)) {
            if (key === 'service' && type === 'baslayalim') continue; // already in title
            if (clean[key]) lines.push(`${label}: ${esc(clean[key])}`);
        }

        const utm = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']
            .map((k) => meta[k] || '-').join('/');
        const hasUtm = utm !== '-/-/-/-';
        if (body.lang === 'en') lines.push('🇬🇧 Dil: İngilizce (İngilizce dönüş yapın)');
        lines.push('');
        lines.push(`🔗 Sayfa: ${esc(meta.page || '-')}${hasUtm ? ` | UTM: ${esc(utm)}` : ''}`);
        lines.push(`🕒 ${istanbulTime()}`);

        const tg = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: env.TELEGRAM_CHAT_ID,
                text: lines.join('\n'),
                parse_mode: 'HTML',
                disable_web_page_preview: true,
            }),
        });

        if (!tg.ok) {
            return json({ ok: false, error: 'telegram_failed' }, 502, cors);
        }
        return json({ ok: true }, 200, cors);
    },
};

function str(value, max) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

// Telegram HTML mode: only &, < and > need escaping in text.
function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Turkish numbers (05xx..., 5xx..., +90 5xx..., landlines 2xx-4xx) or any
// international number written with a leading "+" (health tourism patients).
function isValidPhone(raw) {
    const plus = raw.trim().startsWith('+');
    let digits = raw.replace(/\D/g, '');
    if (plus && !digits.startsWith('90')) return digits.length >= 8 && digits.length <= 15;
    if (digits.startsWith('90') && digits.length === 12) digits = digits.slice(2);
    if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
    return /^[2-5]\d{9}$/.test(digits);
}

function isRateLimited(ip) {
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 5000) {
        for (const [key, times] of hits) {
            if (!times.some((t) => now - t < RATE_WINDOW_MS)) hits.delete(key);
        }
    }
    return recent.length > RATE_LIMIT;
}

function istanbulTime() {
    return new Intl.DateTimeFormat('tr-TR', {
        timeZone: 'Europe/Istanbul',
        dateStyle: 'short',
        timeStyle: 'short',
    }).format(new Date()) + ' (İstanbul)';
}

function json(data, status, headers) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
    });
}

/* ------------------------------------------------- satış görüşmesi (booking) */
//
// Slots are 15 minutes, Mon-Fri 09:00-17:00 Istanbul time, this week and next
// week only. Istanbul has been UTC+3 all year since 2016, so a fixed offset is
// enough. A slot id is the local start time: "2026-12-02T10:15".
//
// Spam protection, cheapest check first:
//   origin allow-list + per-instance IP limit (above), honeypot field,
//   field/e-mail/slot validation, no links in text, throwaway e-mail domains,
//   Cloudflare Turnstile, one upcoming booking per e-mail, 3 bookings per IP
//   per 24 h (stored in D1, so it holds across Worker instances).
// The confirmation e-mail never contains anything the visitor typed, so the
// form cannot be used to send someone else a message of the spammer's choosing.

const IST_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_START_MIN = 9 * 60;
const DAY_END_MIN = 17 * 60;
const SLOT_MIN = 15;
const MIN_LEAD_MS = 60 * 60 * 1000; // no bookings starting within the next hour
const MAX_BOOKINGS_PER_IP_PER_DAY = 3;

const DISPOSABLE_DOMAINS = new Set([
    'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'sharklasers.com', 'grr.la',
    '10minutemail.com', '10minutemail.net', 'tempmail.com', 'temp-mail.org', 'tempmail.net',
    'tempail.com', 'yopmail.com', 'yopmail.net', 'trashmail.com', 'getnada.com', 'dispostable.com',
    'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com', 'mintemail.com', 'emailondeck.com',
    'mohmal.com', 'mailnesia.com', 'moakt.com', 'tempr.email', 'discard.email', 'spamgourmet.com',
]);

const TR_MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const TR_DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const EN_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

let tableReady = false;

async function ensureTable(env) {
    if (tableReady) return;
    await env.DB.batch([
        env.DB.prepare(`CREATE TABLE IF NOT EXISTS bookings (
            slot TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            name TEXT,
            topic TEXT,
            ip TEXT,
            created_at INTEGER NOT NULL
        )`),
        env.DB.prepare('CREATE INDEX IF NOT EXISTS bookings_email ON bookings (email, slot)'),
        env.DB.prepare('CREATE INDEX IF NOT EXISTS bookings_ip ON bookings (ip, created_at)'),
    ]);
    tableReady = true;
}

async function listSlots(env, cors) {
    const headers = { ...cors, 'Cache-Control': 'no-store' };
    if (!env.DB) return json({ ok: false, error: 'not_configured' }, 500, headers);
    await ensureTable(env);
    const { startMs, endMs } = bookingWindow(Date.now());
    const rows = await env.DB.prepare('SELECT slot FROM bookings WHERE slot >= ? AND slot < ?')
        .bind(slotId(startMs), slotId(endMs)).all();
    // Only the taken times go out, never who booked them.
    return json({ ok: true, booked: (rows.results || []).map((r) => r.slot) }, 200, headers);
}

async function bookMeeting(body, ip, env, cors) {
    const fail = (error, status = 400) => json({ ok: false, error }, status, cors);

    // The confirmation e-mail is optional: without RESEND_API_KEY + MAIL_FROM
    // the booking still works and the team sends the calendar invite by hand.
    if (!env.DB || !env.TURNSTILE_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
        return fail('not_configured', 500);
    }

    const name = str(body.name, 100);
    const email = str(body.email, 254).toLowerCase();
    const topic = str(body.topic, 300);
    const slot = str(body.slot, 16);
    const lang = body.lang === 'en' ? 'en' : 'tr';

    if (!name || !email || !topic || !slot) return fail('missing_fields');
    if (body.consent !== true) return fail('no_consent');
    if (name.length < 2 || topic.length < 5) return fail('too_short');
    if (!isValidEmail(email) || DISPOSABLE_DOMAINS.has(email.split('@')[1])) return fail('bad_email');
    if (hasLink(name) || hasLink(topic)) return fail('has_link');

    const now = Date.now();
    if (!isBookableSlot(slot, now)) return fail('bad_slot');

    if (!(await verifyTurnstile(body.turnstile, ip, env))) return fail('captcha_failed', 403);

    await ensureTable(env);

    const upcoming = await env.DB.prepare('SELECT COUNT(*) AS n FROM bookings WHERE email = ? AND slot >= ?')
        .bind(email, slotId(now)).first();
    if (upcoming && upcoming.n > 0) return fail('already_booked', 409);

    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM bookings WHERE ip = ? AND created_at > ?')
        .bind(ip, now - DAY_MS).first();
    if (recent && recent.n >= MAX_BOOKINGS_PER_IP_PER_DAY) return fail('rate_limited', 429);

    try {
        await env.DB.prepare('INSERT INTO bookings (slot, email, name, topic, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .bind(slot, email, name, topic, ip, now).run();
    } catch (err) {
        if (/UNIQUE|constraint/i.test(String(err && err.message || err))) return fail('slot_taken', 409);
        throw err;
    }

    const label = slotLabel(slot);
    const mailOn = Boolean(env.RESEND_API_KEY && env.MAIL_FROM);
    const mailOk = mailOn ? await sendConfirmation(email, slot, lang, env) : false;

    const lines = [
        '<b>📅 Yeni satış görüşmesi</b>',
        '',
        `🗓 ${esc(label.date)}, ${esc(label.time)}`,
        `👤 Ad: ${esc(name)}`,
        `✉️ E-posta: ${esc(email)}`,
        `💬 Konu: ${esc(topic)}`,
        ...(lang === 'en' ? ['🇬🇧 Dil: İngilizce (görüşme ve davet İngilizce olmalı)'] : []),
        '',
        `<a href="${esc(calendarLink(slot, name, email, topic))}">➕ Google Takvim'e ekle (Meet linki burada oluşur)</a>`,
    ];
    if (!mailOn) lines.push('', 'ℹ️ Otomatik e-posta kapalı: takvim davetini kaydedince kişiye e-posta gider.');
    else if (!mailOk) lines.push('', '⚠️ Onay e-postası gönderilemedi: takvim davetini kaydedince kişiye e-posta gider.');
    lines.push(`🕒 Alındı: ${istanbulTime()}`);
    await sendTelegram(env, lines.join('\n'));

    return json({ ok: true, slot, mail: mailOk }, 200, cors);
}

/* ---- slot helpers (same rules as initBooking() in script.js) ---- */

function pad(n) {
    return String(n).padStart(2, '0');
}

// UTC ms -> "YYYY-MM-DDTHH:MM" in Istanbul time.
function slotId(ms) {
    const d = new Date(ms + IST_OFFSET_MS);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function slotToMs(id) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(id);
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - IST_OFFSET_MS;
}

// Monday 00:00 of this week -> Saturday 00:00 of next week (Istanbul).
function bookingWindow(now) {
    const d = new Date(now + IST_OFFSET_MS);
    const dow = (d.getUTCDay() + 6) % 7; // 0 = Monday
    const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) - IST_OFFSET_MS;
    return { startMs, endMs: startMs + 12 * DAY_MS };
}

function isBookableSlot(id, now) {
    const ms = slotToMs(id);
    if (!Number.isFinite(ms) || slotId(ms) !== id) return false; // also rejects 31 Feb etc.
    const d = new Date(ms + IST_OFFSET_MS);
    if ((d.getUTCDay() + 6) % 7 > 4) return false; // weekend
    const min = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (min < DAY_START_MIN || min + SLOT_MIN > DAY_END_MIN || min % SLOT_MIN !== 0) return false;
    if (ms < now + MIN_LEAD_MS) return false;
    const { startMs, endMs } = bookingWindow(now);
    return ms >= startMs && ms < endMs;
}

function slotLabel(id, lang = 'tr') {
    const ms = slotToMs(id);
    const d = new Date(ms + IST_OFFSET_MS);
    const e = new Date(ms + SLOT_MIN * 60 * 1000 + IST_OFFSET_MS);
    return {
        date: lang === 'en'
            ? `${EN_DAYS[(d.getUTCDay() + 6) % 7]}, ${d.getUTCDate()} ${EN_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
            : `${d.getUTCDate()} ${TR_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${TR_DAYS[(d.getUTCDay() + 6) % 7]}`,
        time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}–${pad(e.getUTCHours())}:${pad(e.getUTCMinutes())}`,
    };
}

// For the visitor's own calendar (confirmation e-mail). Fixed text only.
function customerCalendarLink(slot, lang = 'tr') {
    const fmt = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const start = slotToMs(slot);
    const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: lang === 'en' ? 'Call with Assistune' : 'Assistune ile görüşme',
        dates: `${fmt(start)}/${fmt(start + SLOT_MIN * 60 * 1000)}`,
        details: lang === 'en'
            ? 'On Google Meet, 15 minutes. We will email you the meeting link before the call.\n\nhttps://assistune.com/en/'
            : 'Google Meet üzerinden, 15 dakika. Toplantı bağlantısını görüşmeden önce e-postanıza göndereceğiz.\n\nhttps://assistune.com',
        location: 'Google Meet',
        ctz: 'Europe/Istanbul',
    });
    return `https://calendar.google.com/calendar/render?${params}`;
}

function calendarLink(slot, name, email, topic) {
    const fmt = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const start = slotToMs(slot);
    const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: `Assistune görüşmesi: ${name}`,
        dates: `${fmt(start)}/${fmt(start + SLOT_MIN * 60 * 1000)}`,
        details: [
            `Konu: ${topic}`,
            '',
            'Görüşmeye bu davetteki Google Meet bağlantısıyla katılabilirsiniz (15 dakika).',
            '',
            'Görüşmeden en iyi şekilde yararlanmak için:',
            '- Kliniğinizi ve hastalarla şu an nasıl iletişim kurduğunuzu kısaca anlatmaya hazır olun.',
            '- Instagram hesabınızı ve web sitenizi yanınızda açık tutun.',
            '- Görüşmeden ne beklediğinizi önceden düşünün.',
            '',
            'Assistune',
        ].join('\n'),
        add: email,
        ctz: 'Europe/Istanbul',
    });
    return `https://calendar.google.com/calendar/render?${params}`;
}

/* ---- spam checks ---- */

function isValidEmail(email) {
    return /^[^\s@<>()[\]\\,;:"]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i.test(email);
}

function hasLink(text) {
    return /https?:\/\/|www\.|t\.me\/|<a\s/i.test(text);
}

async function verifyTurnstile(token, ip, env) {
    if (typeof token !== 'string' || !token || token.length > 2048) return false;
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET);
    form.append('response', token);
    if (ip !== 'unknown') form.append('remoteip', ip);
    try {
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
        const data = await res.json();
        return data.success === true && (!data.action || data.action === 'satis_gorusmesi');
    } catch {
        return false;
    }
}

/* ---- outgoing messages ---- */

async function sendTelegram(env, text) {
    try {
        const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true }),
        });
        return res.ok;
    } catch {
        return false;
    }
}

// Only fixed text + the slot time: nothing the visitor typed goes into it.
const MAIL_TEXT = {
    tr: {
        subject: (date, time) => `Görüşme talebiniz alındı: ${date}, ${time}`,
        hello: 'Merhaba,',
        received: 'Assistune ekibiyle görüşme talebiniz alındı.',
        date: 'Tarih', time: 'Saat', tz: 'Türkiye saati',
        meet: 'Google Meet üzerinden, 15 dakika', meetShort: 'Google Meet · 15 dakika',
        calendar: 'Google Takviminize ekleyin',
        link: 'Toplantı bağlantısını görüşmeden önce bu e-posta adresine ayrıca göndereceğiz.',
        tipsTitle: 'Görüşmeden en iyi şekilde yararlanmak için',
        tips: [
            'Kliniğinizi ve hastalarla şu an nasıl iletişim kurduğunuzu kısaca anlatmaya hazır olun.',
            'Instagram hesabınızı ve web sitenizi yanınızda açık tutun.',
            'Görüşmeden ne beklediğinizi önceden düşünün.',
        ],
        change: 'Saati değiştirmeniz gerekirse bu e-postayı yanıtlamanız yeterli.',
        bye: 'Görüşmek üzere,',
        notYou: 'Bu talebi siz oluşturmadıysanız bu e-postayı dikkate almayın; size başka e-posta gönderilmeyecek.',
        home: 'https://assistune.com/',
    },
    en: {
        subject: (date, time) => `Your call request is confirmed: ${date}, ${time}`,
        hello: 'Hello,',
        received: 'We’ve received your request for a call with the Assistune team.',
        date: 'Date', time: 'Time', tz: 'Turkey time, GMT+3',
        meet: 'On Google Meet, 15 minutes', meetShort: 'Google Meet · 15 minutes',
        calendar: 'Add to your Google Calendar',
        link: 'We’ll send the meeting link to this email address before the call.',
        tipsTitle: 'To get the most out of the call',
        tips: [
            'Be ready to briefly describe your clinic and how you currently communicate with patients.',
            'Keep your Instagram account and website open.',
            'Think ahead about what you’d like to get out of the call.',
        ],
        change: 'Need a different time? Just reply to this email.',
        bye: 'Talk soon,',
        notYou: 'If you didn’t make this request, please ignore this email; you won’t receive any further emails.',
        home: 'https://assistune.com/en/',
    },
};

async function sendConfirmation(email, slot, lang, env) {
    const m = MAIL_TEXT[lang] || MAIL_TEXT.tr;
    const label = slotLabel(slot, lang);
    const calLink = customerCalendarLink(slot, lang);
    const subject = m.subject(label.date, label.time.split('–')[0]);
    const text = [
        m.hello,
        '',
        m.received,
        '',
        `${m.date}: ${label.date}`,
        `${m.time}: ${label.time} (${m.tz})`,
        m.meet,
        '',
        `${m.calendar}: ${calLink}`,
        '',
        m.link,
        '',
        `${m.tipsTitle}:`,
        ...m.tips.map((tip) => `- ${tip}`),
        '',
        m.change,
        '',
        m.bye,
        'Assistune',
        '',
        '—',
        m.notYou,
    ].join('\n');

    const html = `<!doctype html><html lang="${lang === 'en' ? 'en' : 'tr'}"><body style="margin:0;padding:24px;background:#f7f6f3;font-family:Inter,Arial,sans-serif;color:#0a0a0a">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid rgba(10,10,10,.09);border-top:2px solid #0a0a0a;padding:32px">
<a href="${m.home}" style="display:inline-block;margin:0 0 28px"><img src="https://assistune.com/images/email-logo.png" width="140" height="51" alt="Assistune" style="display:block;border:0;width:140px;height:auto"></a>
<p style="margin:0 0 16px;font-size:16px">${esc(m.hello)}</p>
<p style="margin:0 0 20px;font-size:16px">${esc(m.received)}</p>
<table role="presentation" style="width:100%;border-collapse:collapse;background:#c6f68d;margin:0 0 20px"><tr><td style="padding:16px 18px;font-size:15px;line-height:1.6">
<strong>${esc(label.date)}</strong><br>${esc(label.time)} (${esc(m.tz)})<br>${esc(m.meetShort)}</td></tr></table>
<table role="presentation" style="border-collapse:collapse;margin:0 0 24px"><tr><td style="background:#0a0a0a;border-radius:2px"><a href="${esc(calLink)}" style="display:inline-block;padding:13px 20px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${esc(m.calendar)} &rarr;</a></td></tr></table>
<p style="margin:0 0 20px;font-size:15px">${esc(m.link)}</p>
<p style="margin:0 0 8px;font-size:15px;font-weight:600">${esc(m.tipsTitle)}</p>
<ul style="margin:0 0 20px;padding-left:20px;font-size:15px;line-height:1.6;color:#3d3a40">
${m.tips.map((tip) => `<li>${esc(tip)}</li>`).join('\n')}
</ul>
<p style="margin:0 0 20px;font-size:15px">${esc(m.change)}</p>
<p style="margin:0;font-size:15px">${esc(m.bye)}<br><strong>Assistune</strong></p>
</div>
<p style="max-width:520px;margin:16px auto 0;font-size:12px;color:#8a8590">${esc(m.notYou)}</p>
</body></html>`;

    const payload = { from: env.MAIL_FROM, to: [email], subject, text, html };
    if (env.MAIL_REPLY_TO) payload.reply_to = env.MAIL_REPLY_TO;
    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        return res.ok;
    } catch {
        return false;
    }
}
