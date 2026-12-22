/**
 * Assistune site script: header menus, scroll reveal, UTM capture, forms.
 *
 * Every form posts to a Cloudflare Worker that forwards the request to a
 * Telegram chat. The Telegram bot token lives only in the Worker's secrets,
 * never in this file. See telegram-worker/README.md.
 */

// Cloudflare Worker that forwards the forms to Telegram (telegram-worker/worker.js).
const FORM_ENDPOINT = 'https://assistune-form.arslanardakerem3.workers.dev';

// Cloudflare Turnstile site key (public, safe to keep here) for /satis-gorusmesi/.
// On localhost Cloudflare's always-pass test key is used instead.
const TURNSTILE_SITE_KEY = '0x4AAAAAAGaNPBX_NC4iClIs';
const TURNSTILE_TEST_KEY = '1x00000000000000000000AA';

// Page language: <html lang="tr|en">. English pages live under /en/.
const LANG = document.documentElement.lang === 'en' ? 'en' : 'tr';
const I18N = {
    tr: {
        menuOpen: 'Menüyü aç',
        menuClose: 'Menüyü kapat',
        required: 'Lütfen zorunlu alanları doldurun.',
        badPhone: 'Telefon numarası geçerli görünmüyor. Örnek: 0532 123 45 67',
        consent: 'Devam etmek için onay kutusunu işaretleyin.',
        sending: 'Gönderiliyor…',
        received: 'Talebiniz bize ulaştı.',
        failed: 'Bir sorun oluştu, lütfen tekrar deneyin.',
        allFields: 'Lütfen tüm alanları doldurun.',
        captchaWait: 'Güvenlik doğrulaması bekleniyor, birkaç saniye sonra tekrar deneyin.',
        book: 'Randevuyu al',
        freeSlots: (n) => `, ${n} boş saat`,
        noFreeSlots: ', boş saat yok',
        weekFull: 'Bu haftada boş saat kalmadı. Gelecek haftaya bakın.',
        taken: 'dolu',
        months: ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'],
        days: ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma'],
        short: ['Pzt', 'Sal', 'Çar', 'Per', 'Cum'],
        dayLabel: (d, month, day) => `${d} ${month} ${day}`,
        bookErrors: {
            slot_taken: 'Bu saat az önce doldu. Lütfen başka bir saat seçin.',
            bad_slot: 'Bu saat artık seçilemiyor. Lütfen başka bir saat seçin.',
            already_booked: 'Bu e-posta adresiyle zaten yaklaşan bir randevunuz var. Değiştirmek için onay e-postasını yanıtlayın.',
            bad_email: 'E-posta adresi geçerli görünmüyor. Lütfen kalıcı bir e-posta adresi yazın.',
            has_link: 'Lütfen alanlara bağlantı (link) eklemeyin.',
            too_short: 'Lütfen adınızı ve konuyu biraz daha açık yazın.',
            captcha_failed: 'Güvenlik doğrulaması tamamlanamadı. Lütfen tekrar deneyin.',
            rate_limited: 'Çok fazla deneme yapıldı. Lütfen biraz sonra tekrar deneyin.',
        },
    },
    en: {
        menuOpen: 'Open menu',
        menuClose: 'Close menu',
        required: 'Please fill in the required fields.',
        badPhone: 'That phone number doesn’t look right. Please include your country code, e.g. +44 7700 900123',
        consent: 'Please tick the consent box to continue.',
        sending: 'Sending…',
        received: 'We’ve received your request.',
        failed: 'Something went wrong. Please try again.',
        allFields: 'Please fill in all fields.',
        captchaWait: 'Waiting for the security check. Please try again in a few seconds.',
        book: 'Book the call',
        freeSlots: (n) => `, ${n} free ${n === 1 ? 'slot' : 'slots'}`,
        noFreeSlots: ', no free slots',
        weekFull: 'No free slots left this week. Take a look at next week.',
        taken: 'taken',
        months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
        short: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        dayLabel: (d, month, day) => `${day}, ${d} ${month}`,
        bookErrors: {
            slot_taken: 'That time was just taken. Please pick another one.',
            bad_slot: 'That time can no longer be booked. Please pick another one.',
            already_booked: 'You already have an upcoming call booked with this email address. To change it, reply to the confirmation email.',
            bad_email: 'That email address doesn’t look valid. Please use a permanent email address.',
            has_link: 'Please don’t include links in the fields.',
            too_short: 'Please write your name and topic in a bit more detail.',
            captcha_failed: 'The security check couldn’t be completed. Please try again.',
            rate_limited: 'Too many attempts. Please try again in a little while.',
        },
    },
}[LANG];

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
const desktopNav = window.matchMedia('(min-width: 1081px)');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

document.addEventListener('DOMContentLoaded', () => {
    captureUtm();
    initHeader();
    initMenus();
    initMobileMenu();
    initLangMenu();
    initReveal();
    initFaq();
    initServicePicker();
    document.querySelectorAll('[data-lead-form]').forEach(initLeadForm);
    document.querySelectorAll('[data-booking]').forEach(initBooking);
    document.querySelectorAll('[data-chat-loop]').forEach(initChatLoop);
});

// Deep links like /asistan/#demo: make sure we land on the section even if
// the browser's own jump happened before layout settled (fonts, redirects).
window.addEventListener('load', () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id && document.getElementById(id);
    if (!target) return;
    const top = target.getBoundingClientRect().top;
    if (top > 120 || top < -10) target.scrollIntoView({ behavior: 'instant', block: 'start' });
});

/* ---------------------------------------------------------------- header */

function initHeader() {
    const nav = document.querySelector('[data-nav]');
    if (!nav) return;
    const update = () => nav.classList.toggle('scrolled', window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
}

// Desktop: panels open on hover (with a short close delay so moving between
// menus doesn't flicker), on keyboard focus, or by clicking the caret.
// Mobile: the caret toggles an accordion.
function initMenus() {
    const items = Array.from(document.querySelectorAll('[data-menu]'));
    if (!items.length) return;

    const setOpen = (item, open) => {
        item.classList.toggle('open', open);
        item.querySelector('.menu-caret').setAttribute('aria-expanded', String(open));
    };
    const closeOthers = (keep) => items.forEach((i) => { if (i !== keep) setOpen(i, false); });

    items.forEach((item) => {
        const caret = item.querySelector('.menu-caret');
        let closeTimer = null;

        item.addEventListener('mouseenter', () => {
            if (!desktopNav.matches) return;
            clearTimeout(closeTimer);
            closeOthers(item);
            setOpen(item, true);
        });
        item.addEventListener('mouseleave', () => {
            if (!desktopNav.matches) return;
            closeTimer = setTimeout(() => setOpen(item, false), 150);
        });
        item.addEventListener('focusin', () => {
            if (!desktopNav.matches) return;
            closeOthers(item);
            setOpen(item, true);
        });
        item.addEventListener('focusout', (e) => {
            if (!desktopNav.matches) return;
            if (!item.contains(e.relatedTarget)) setOpen(item, false);
        });
        caret.addEventListener('click', () => {
            const open = !item.classList.contains('open');
            if (desktopNav.matches) closeOthers(item);
            setOpen(item, open);
        });
        item.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && item.classList.contains('open')) {
                setOpen(item, false);
                item.querySelector('.menu-link').focus();
                e.stopPropagation();
            }
        });
        // Clicking a link inside a panel (e.g. same-page anchor) closes it.
        item.querySelectorAll('.menu-panel a').forEach((a) => a.addEventListener('click', () => setOpen(item, false)));
    });

    desktopNav.addEventListener('change', () => items.forEach((i) => setOpen(i, false)));

    // Desktop panels close once the page scrolls away (pointer may not move).
    let lastY = window.scrollY;
    window.addEventListener('scroll', () => {
        if (!desktopNav.matches) return;
        if (Math.abs(window.scrollY - lastY) > 40) {
            items.forEach((i) => { if (!i.contains(document.activeElement)) setOpen(i, false); });
            lastY = window.scrollY;
        }
    }, { passive: true });
    items.forEach((i) => i.addEventListener('mouseenter', () => { lastY = window.scrollY; }));
}

// Language menu next to the logo: click to open, closes on outside click or Escape.
function initLangMenu() {
    const root = document.querySelector('[data-lang-menu]');
    if (!root) return;
    const btn = root.querySelector('.lang-btn');
    const setOpen = (open) => {
        root.classList.toggle('open', open);
        btn.setAttribute('aria-expanded', String(open));
    };
    btn.addEventListener('click', () => setOpen(!root.classList.contains('open')));
    document.addEventListener('click', (e) => { if (!root.contains(e.target)) setOpen(false); });
    root.addEventListener('focusout', (e) => { if (!root.contains(e.relatedTarget)) setOpen(false); });
    root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && root.classList.contains('open')) {
            setOpen(false);
            btn.focus();
        }
    });
}

function initMobileMenu() {
    const toggle = document.getElementById('nav-toggle');
    const menu = document.getElementById('site-menu');
    if (!toggle || !menu) return;

    const setOpen = (open) => {
        menu.classList.toggle('open', open);
        document.body.classList.toggle('menu-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', open ? I18N.menuClose : I18N.menuOpen);
    };

    toggle.addEventListener('click', () => setOpen(!menu.classList.contains('open')));
    menu.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menu.classList.contains('open')) {
            setOpen(false);
            toggle.focus();
        }
    });
    desktopNav.addEventListener('change', () => setOpen(false));
}

/* ---------------------------------------------------------------- reveal */

function initReveal() {
    const els = document.querySelectorAll('.reveal');
    if (!els.length) return;
    if (reduceMotion.matches || !('IntersectionObserver' in window)) {
        els.forEach((el) => el.classList.add('in'));
        return;
    }
    const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                entry.target.classList.add('in');
                io.unobserve(entry.target);
            }
        });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    els.forEach((el) => io.observe(el));
}

/* ------------------------------------------------------------------- faq */

// Critically damped spring (no overshoot) on each card's --p. A click only changes
// the target: position and velocity carry on, so it can be reversed at any moment.
function initFaq() {
    const OMEGA = (2 * Math.PI) / 0.35; // response: 0.35 s
    document.querySelectorAll('.faq details').forEach((card) => {
        const body = card.querySelector('.faq-body');
        let x = card.open ? 1 : 0;
        let v = 0;
        let target = x;
        let frame = 0;
        let last = 0;

        // At rest nothing stays inline: the browser's own open/closed state rules.
        const settle = () => {
            cancelAnimationFrame(frame);
            frame = 0;
            x = target;
            v = 0;
            card.open = target === 1;
            card.style.removeProperty('--p');
            body.style.height = '';
        };
        const paint = () => {
            card.style.setProperty('--p', x.toFixed(4));
            body.style.height = `${x * body.scrollHeight}px`;
        };
        const tick = (now) => {
            const dt = Math.max(0, now - last) / 1000; // exact at any frame rate
            last = now;
            const d = x - target;
            const k = (v + OMEGA * d) * dt;
            const decay = Math.exp(-OMEGA * dt);
            v = (v - OMEGA * k) * decay;
            x = Math.min(1, Math.max(0, target + (d + k) * decay));
            if (Math.abs(x - target) < 0.002 && Math.abs(v) < 0.02) {
                settle();
                return;
            }
            paint();
            frame = requestAnimationFrame(tick);
        };

        card.querySelector('summary').addEventListener('click', (e) => {
            if (reduceMotion.matches) return; // native toggle, CSS cross-fade
            e.preventDefault();
            target = target ? 0 : 1;
            card.classList.toggle('is-open', target === 1);
            if (frame) return;
            card.open = true;
            paint();
            last = performance.now();
            frame = requestAnimationFrame(tick);
        });
        // Opened without a click here (find in page, reduced motion): stay in sync.
        card.addEventListener('toggle', () => {
            if (frame) return;
            x = target = card.open ? 1 : 0;
            card.classList.toggle('is-open', card.open);
        });
    });
}

/* ------------------------------------------------------------------- UTM */

function captureUtm() {
    try {
        const params = new URLSearchParams(location.search);
        const found = {};
        UTM_KEYS.forEach((k) => { if (params.get(k)) found[k] = params.get(k).slice(0, 150); });
        if (Object.keys(found).length) sessionStorage.setItem('assistune_utm', JSON.stringify(found));
    } catch (e) { /* storage blocked: ignore */ }
}

function readUtm() {
    try {
        return JSON.parse(sessionStorage.getItem('assistune_utm') || '{}') || {};
    } catch (e) {
        return {};
    }
}

/* --------------------------------------------------------- service cards */

// /baslayalim/ and /en/get-started/: radio cards + ?hizmet= (or ?service=)
// asistan|ai|ajans|genel preselect.
function initServicePicker() {
    const picker = document.querySelector('[data-service-picker]');
    if (!picker) return;
    try {
        const params = new URLSearchParams(location.search);
        const wanted = params.get('hizmet') || params.get('service');
        const input = wanted && picker.querySelector(`input[data-key="${CSS.escape(wanted)}"]`);
        if (input) input.checked = true;
    } catch (e) { /* ignore */ }
}

/* ----------------------------------------------------------------- forms */

function isValidPhone(raw) {
    const value = String(raw || '').trim();
    const plus = value.startsWith('+');
    let digits = value.replace(/\D/g, '');
    if (plus && !digits.startsWith('90')) return digits.length >= 8 && digits.length <= 15;
    if (digits.startsWith('90') && digits.length === 12) digits = digits.slice(2);
    if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
    return /^[2-5]\d{9}$/.test(digits);
}

function initLeadForm(form) {
    const button = form.querySelector('button[type="submit"]');
    const label = button.querySelector('.btn-label');
    const status = form.querySelector('.form-status');
    const idleText = label ? label.textContent : button.textContent;

    const show = (text, kind) => {
        status.textContent = text;
        status.className = 'form-status span-2' + (kind ? ' ' + kind : '');
    };

    const mark = (el, bad) => {
        const target = el.closest('fieldset') || el;
        target.setAttribute('aria-invalid', bad ? 'true' : 'false');
    };

    form.addEventListener('input', (e) => {
        if (e.target.getAttribute('aria-invalid') === 'true') mark(e.target, false);
        const fs = e.target.closest('fieldset[aria-invalid="true"]');
        if (fs) fs.setAttribute('aria-invalid', 'false');
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form).entries());

        // Required fields (radio groups count once).
        let firstInvalid = null;
        const seen = new Set();
        form.querySelectorAll('[required]').forEach((el) => {
            if (el.name === 'consent' || seen.has(el.name)) return;
            seen.add(el.name);
            const empty = !String(data[el.name] || '').trim();
            mark(el, empty);
            if (empty && !firstInvalid) firstInvalid = el;
        });
        if (firstInvalid) {
            show(I18N.required, 'err');
            firstInvalid.focus();
            return;
        }
        const phone = form.elements.phone;
        if (!isValidPhone(data.phone)) {
            mark(phone, true);
            show(I18N.badPhone, 'err');
            phone.focus();
            return;
        }
        if (!form.elements.consent.checked) {
            show(I18N.consent, 'err');
            form.elements.consent.focus();
            return;
        }

        delete data.consent;
        const payload = Object.assign({}, data, readUtm(), {
            form_type: form.dataset.formType,
            consent: true,
            lang: LANG,
            page: location.pathname + location.hash,
        });

        button.disabled = true;
        button.classList.add('is-loading');
        if (label) label.textContent = I18N.sending;
        show('');

        try {
            const res = await fetch(FORM_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            form.reset();
            if (form.querySelector('[data-service-picker]')) initServicePicker();
            show(form.dataset.success || I18N.received, 'ok');
        } catch (err) {
            show(I18N.failed, 'err');
        } finally {
            button.disabled = false;
            button.classList.remove('is-loading');
            if (label) label.textContent = idleText;
        }
    });
}

/* --------------------------------------------------- satış görüşmesi */

// Same rules as the Worker (telegram-worker/worker.js): Mon-Fri, 09:00-17:00
// Istanbul time (fixed UTC+3), 15-minute slots, this week + next week, nothing
// that starts within the next hour. The Worker re-checks everything.
const BK = {
    offset: 3 * 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    start: 9 * 60,
    end: 17 * 60,
    step: 15,
    lead: 60 * 60 * 1000,
    months: I18N.months,
    days: I18N.days,
    short: I18N.short,
};

const BOOK_ERRORS = I18N.bookErrors;

function bkPad(n) { return String(n).padStart(2, '0'); }

function bkId(ms) {
    const d = new Date(ms + BK.offset);
    return `${d.getUTCFullYear()}-${bkPad(d.getUTCMonth() + 1)}-${bkPad(d.getUTCDate())}T${bkPad(d.getUTCHours())}:${bkPad(d.getUTCMinutes())}`;
}

// Two weeks of weekdays, each with its 32 slots (UTC ms of the start).
function bkWeeks(now) {
    const d = new Date(now + BK.offset);
    const dow = (d.getUTCDay() + 6) % 7;
    const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) - BK.offset;
    return [0, 1].map((w) => [0, 1, 2, 3, 4].map((i) => {
        const dayMs = monday + (w * 7 + i) * BK.day;
        const slots = [];
        for (let m = BK.start; m + BK.step <= BK.end; m += BK.step) slots.push(dayMs + m * 60 * 1000);
        return { dayMs, index: i, slots };
    }));
}

function bkLabel(ms) {
    const d = new Date(ms + BK.offset);
    const e = new Date(ms + BK.step * 60 * 1000 + BK.offset);
    return {
        day: I18N.dayLabel(d.getUTCDate(), BK.months[d.getUTCMonth()], BK.days[(d.getUTCDay() + 6) % 7]),
        time: `${bkPad(d.getUTCHours())}:${bkPad(d.getUTCMinutes())}–${bkPad(e.getUTCHours())}:${bkPad(e.getUTCMinutes())}`,
    };
}

function initBooking(root) {
    const daysEl = root.querySelector('[data-days]');
    const slotsEl = root.querySelector('[data-slots]');
    const dayTitle = root.querySelector('[data-day-title]');
    const weekTabs = Array.from(root.querySelectorAll('[data-week]'));
    const form = root.querySelector('[data-booking-form]');
    const done = root.querySelector('[data-booking-done]');
    const picked = form.querySelector('[data-picked]');
    const status = form.querySelector('.form-status');
    const button = form.querySelector('button[type="submit"]');
    const buttonLabel = button.querySelector('.btn-label');
    const captchaEl = form.querySelector('[data-captcha]');
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    const siteKey = local ? TURNSTILE_TEST_KEY : TURNSTILE_SITE_KEY;

    let booked = new Set();
    let week = 0;
    let dayIndex = null;
    let slot = null;
    let widgetId = null;
    let token = '';

    const isOpen = (ms) => ms >= Date.now() + BK.lead && !booked.has(bkId(ms));
    const show = (text, kind) => {
        status.textContent = text;
        status.className = 'form-status' + (kind ? ' ' + kind : '');
    };

    function renderDays() {
        const weeks = bkWeeks(Date.now());
        const days = weeks[week];
        weekTabs.forEach((t) => t.setAttribute('aria-selected', String(+t.dataset.week === week)));
        if (dayIndex === null || !days[dayIndex].slots.some(isOpen)) {
            const first = days.find((d) => d.slots.some(isOpen));
            dayIndex = first ? first.index : 0;
        }
        // Buttons are reused, never rebuilt: focus stays put and the press can finish.
        days.forEach((d) => {
            const open = d.slots.filter(isOpen).length;
            const date = new Date(d.dayMs + BK.offset);
            let b = daysEl.children[d.index];
            if (!b) {
                b = document.createElement('button');
                b.type = 'button';
                b.className = 'book-day';
                b.innerHTML = '<span class="bd-name"></span><span class="bd-num"></span><span class="bd-mon"></span>';
                b.addEventListener('click', () => { dayIndex = d.index; renderDays(); });
                daysEl.appendChild(b);
            }
            b.disabled = open === 0;
            b.setAttribute('aria-pressed', String(d.index === dayIndex));
            b.children[0].textContent = BK.short[d.index];
            b.children[1].textContent = date.getUTCDate();
            b.children[2].textContent = BK.months[date.getUTCMonth()].slice(0, 3);
            b.setAttribute('aria-label', `${bkLabel(d.dayMs).day}${open ? I18N.freeSlots(open) : I18N.noFreeSlots}`);
        });
        renderSlots(days[dayIndex]);
    }

    function renderSlots(day) {
        const open = day.slots.filter(isOpen);
        dayTitle.textContent = open.length ? bkLabel(day.dayMs).day : I18N.weekFull;
        if (!open.length) { slotsEl.replaceChildren(); return; }
        day.slots.forEach((ms, i) => {
            let b = slotsEl.children[i];
            if (!b) {
                b = document.createElement('button');
                b.type = 'button';
                b.className = 'book-slot';
                b.addEventListener('click', () => pick(+b.dataset.ms));
                slotsEl.appendChild(b);
            }
            b.dataset.ms = ms;
            b.textContent = bkLabel(ms).time.split('–')[0];
            b.disabled = !isOpen(ms);
            b.setAttribute('aria-pressed', String(slot === ms));
            if (b.disabled) b.setAttribute('aria-label', `${b.textContent}, ${I18N.taken}`);
            else b.removeAttribute('aria-label');
        });
    }

    function pick(ms) {
        slot = ms;
        const l = bkLabel(ms);
        picked.textContent = `${l.day}, ${l.time}`;
        form.hidden = false;
        root.classList.add('has-pick');
        show('');
        renderDays();
        mountCaptcha();
        if (window.matchMedia('(max-width: 900px)').matches) form.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
        form.elements.name.focus({ preventScroll: true });
    }

    function mountCaptcha() {
        if (widgetId !== null || !siteKey) return;
        if (!window.turnstile) { setTimeout(mountCaptcha, 300); return; }
        widgetId = window.turnstile.render(captchaEl, {
            sitekey: siteKey,
            action: 'satis_gorusmesi',
            language: LANG,
            appearance: 'interaction-only',
            callback: (t) => { token = t; },
            'expired-callback': () => { token = ''; },
            'error-callback': () => { token = ''; },
        });
    }

    function resetCaptcha() {
        token = '';
        if (widgetId !== null && window.turnstile) window.turnstile.reset(widgetId);
    }

    async function loadBooked() {
        try {
            const res = await fetch(FORM_ENDPOINT + '/slots', { cache: 'no-store' });
            const data = await res.json();
            if (data && Array.isArray(data.booked)) booked = new Set(data.booked);
        } catch (e) { /* show every slot; the Worker still rejects taken ones */ }
        renderDays();
    }

    weekTabs.forEach((t) => t.addEventListener('click', () => {
        week = +t.dataset.week;
        dayIndex = null;
        renderDays();
    }));

    form.querySelector('[data-change]').addEventListener('click', () => {
        root.querySelector('.book-cal').scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
        const current = slotsEl.querySelector('[aria-pressed="true"]');
        if (current) current.focus({ preventScroll: true });
    });

    form.addEventListener('input', (e) => {
        if (e.target.getAttribute('aria-invalid') === 'true') e.target.setAttribute('aria-invalid', 'false');
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form).entries());
        const fields = ['name', 'email', 'topic'];
        let bad = null;
        fields.forEach((f) => {
            const empty = !String(data[f] || '').trim();
            form.elements[f].setAttribute('aria-invalid', String(empty));
            if (empty && !bad) bad = form.elements[f];
        });
        if (bad) { show(I18N.allFields, 'err'); bad.focus(); return; }
        if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(data.email.trim())) {
            form.elements.email.setAttribute('aria-invalid', 'true');
            show(BOOK_ERRORS.bad_email, 'err');
            form.elements.email.focus();
            return;
        }
        if (!form.elements.consent.checked) {
            show(I18N.consent, 'err');
            form.elements.consent.focus();
            return;
        }
        if (!slot || !isOpen(slot)) {
            show(BOOK_ERRORS.bad_slot, 'err');
            renderDays();
            return;
        }
        if (!token) {
            show(I18N.captchaWait, 'err');
            mountCaptcha();
            return;
        }

        button.disabled = true;
        button.classList.add('is-loading');
        buttonLabel.textContent = I18N.sending;
        show('');

        try {
            const res = await fetch(FORM_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.assign({}, readUtm(), {
                    form_type: 'satis_gorusmesi',
                    name: data.name,
                    email: data.email,
                    topic: data.topic,
                    website: data.website,
                    slot: bkId(slot),
                    turnstile: token,
                    consent: true,
                    lang: LANG,
                    page: location.pathname,
                })),
            });
            const out = await res.json().catch(() => ({}));
            if (!res.ok || !out.ok) {
                const err = new Error(out.error || 'HTTP ' + res.status);
                err.code = out.error;
                throw err;
            }
            const l = bkLabel(slot);
            done.querySelector('[data-done-time]').textContent = `${l.day}, ${l.time}`;
            done.querySelectorAll('[data-done-email]').forEach((el) => { el.textContent = data.email.trim(); });
            done.querySelector('[data-done-mail]').hidden = out.mail !== true;
            done.querySelector('[data-done-nomail]').hidden = out.mail === true;
            root.querySelector('.book-cal').hidden = true;
            form.hidden = true;
            done.hidden = false;
            root.classList.add('is-done');
            done.focus({ preventScroll: true });
            root.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
        } catch (err) {
            if (err.code === 'slot_taken' || err.code === 'bad_slot') {
                booked.add(bkId(slot));
                slot = null;
                renderDays();
            }
            show(BOOK_ERRORS[err.code] || I18N.failed, 'err');
            resetCaptcha();
        } finally {
            button.disabled = false;
            button.classList.remove('is-loading');
            buttonLabel.textContent = I18N.book;
        }
    });

    renderDays();
    loadBooked();
}

/* ------------------------------------------------------------- chat loop */
// Home hero: sample Instagram conversations that play one after another, forever.
// The first conversation is rendered in the HTML, so without JS (or with reduced
// motion) a single static conversation is shown.
function initChatLoop(root) {
    const dataEl = root.querySelector('[data-cl-data]');
    const body = root.querySelector('[data-cl-body]');
    const langEl = root.querySelector('[data-cl-lang]');
    if (!dataEl || !body) return;
    let convs;
    try { convs = JSON.parse(dataEl.textContent); } catch (e) { return; }
    if (!convs.length || reduceMotion.matches) return;

    const aiLabel = LANG === 'en' ? 'AI assistant' : 'AI asistan';
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const whileHidden = async () => { while (document.hidden) await wait(400); };
    const el = (cls, text) => {
        const d = document.createElement('div');
        d.className = cls;
        if (text != null) d.textContent = text;
        return d;
    };

    const bubble = (who, text) => {
        const d = el('msg ' + (who === 'in' ? 'msg-in' : 'msg-out') + ' cl-in');
        if (who !== 'in') {
            const tag = document.createElement('span');
            tag.className = 'msg-tag';
            tag.textContent = aiLabel;
            d.appendChild(tag);
        }
        d.appendChild(document.createTextNode(text));
        return d;
    };
    // The box is overflow: hidden; keep the newest message in view as the chat grows.
    const add = (node) => {
        body.appendChild(node);
        body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
    };

    async function play(conv) {
        body.classList.add('is-leaving');
        await wait(450);
        body.replaceChildren();
        body.classList.remove('is-leaving');
        if (langEl) langEl.textContent = conv.lang;
        for (const [who, text] of conv.msgs) {
            await whileHidden();
            if (who === 'in') {
                await wait(500);
            } else {
                const typing = el('cl-typing cl-in');
                typing.innerHTML = '<i></i><i></i><i></i>';
                add(typing);
                await wait(1200);
                typing.remove();
            }
            add(bubble(who, text));
            await wait(who === 'in' ? 600 : 900);
        }
        const result = el('cl-result cl-in');
        const tag = document.createElement('span');
        tag.className = 'tag ' + conv.tag[0];
        tag.textContent = conv.tag[1];
        result.appendChild(tag);
        add(result);
        await wait(2300);
    }

    (async () => {
        let i = 0;
        await wait(2000);
        for (;;) {
            await whileHidden();
            i = (i + 1) % convs.length;
            await play(convs[i]);
        }
    })();
}
