// Shared code for the public pages. No framework, no Firebase: everything goes through the Worker.
import { ghqrFor } from './lib/ghqr.js';
import './lib/report.js'; // quiet browser-error reporting to the Worker (see docs/MONITORING.md)
import './lib/install.js'; // the Memories app: install sheet + service worker on every page
import { routeFor } from './lib/charge-rules.js';
const CFG = window.MEMORIES_CONFIG || {};
export const params = new URLSearchParams(location.search);
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
// Who built the platform: shown in the site footer, on every staff screen and on every ticket.
export const CREDIT = 'Platform designed & built by EvolveIT';
import { esc } from './lib/shared.js';
import { applyTheme } from './lib/theme.js';
export { esc, normalizePhone, pes, formatAccra, accraDayKey, nightKey, BITS_ACK_TEXT, promoDiscount, promoText, pickPromo } from './lib/shared.js';
export const money = p => { const n = Number(p || 0); return `GHS ${(n / 100).toLocaleString('en-GH', { minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 })}`; };
// A bill linked to a table booking: the table's price is its minimum spend. Shows what's added when
// the drinks are under it, and the table's payment (gate or online) taken off as credit.
export const tableBillLines = (b, cls = 'ln') => `${b?.minimumTopUpPesewas ? `<div class="${cls}"><span>Unspent minimum spend <small>(table minimum ${money(b.minSpendPesewas)})</small></span><span>+${money(b.minimumTopUpPesewas)}</span></div>` : ''}${b?.prepaidPesewas ? `<div class="${cls}"><span>Table ${b.prepaidHow ? b.prepaidHow.toLowerCase() : 'paid'} <small>(counts towards the drinks)</small></span><span>−${money(b.prepaidPesewas)}</span></div>` : ''}`;

// ── Dates: Ghana is UTC+0, so every date is formatted in UTC ──
const D = (d, o) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o }).toUpperCase();
export const dow = d => D(d, { weekday: 'short' });
export const dd = d => D(d, { day: '2-digit' });
export const mon = d => D(d, { month: 'short' });
export const longDate = d => D(d, { weekday: 'long', day: 'numeric', month: 'long' });
export const shortDate = d => `${dow(d)} ${dd(d)} ${mon(d)}`;
export const time = d => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit', hour12: true }).replace(':00', '').replace(' ', '').toUpperCase();
export const doors = e => (e.doors ? `DOORS ${String(e.doors).replace(/^doors\s*/i, '').toUpperCase()}` : `DOORS ${time(e.date)}`);
export const dateStamp = (d, cls = '') => `<div class="date-stamp ${cls}"><span class="dow">${dow(d)}</span><span class="dd">${dd(d)}</span><span class="mon">${mon(d)}</span></div>`;
// "TONIGHT" / "THIS FRIDAY" / "NEXT AT MEMORIES" for the lead night.
export function whenLabel(d) {
  const day = x => new Date(x).toISOString().slice(0, 10);
  const days = Math.round((new Date(day(d)) - new Date(day(Date.now()))) / 864e5);
  if (days === 0) return 'Tonight';
  if (days === 1) return 'Tomorrow night';
  if (days > 1 && days < 7) return `This ${new Date(d).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' })}`;
  return 'Next at Memories';
}
// Phones: the sticky bar that keeps the one next step on screen (tickets, tables, a night). Hidden
// on desktop, where the page's own button is already in view.
export function buyBar({ sum = '', small = '', label, href }) {
  let bar = $('#buybar');
  if (!bar) { bar = document.createElement('aside'); bar.className = 'buybar'; bar.id = 'buybar'; bar.setAttribute('aria-label', label); document.body.append(bar); }
  bar.innerHTML = `${sum ? `<div class="sum">${esc(sum)}${small ? `<small>${esc(small)}</small>` : ''}</div>` : ''}<a class="btn red" href="${esc(href)}">${esc(label)} <span class="arrow">→</span></a>`;
  requestAnimationFrame(() => { bar.classList.add('show'); if (innerWidth < 900) document.body.style.setProperty('--bar-h', `${bar.offsetHeight}px`); });
}
export const img = (src, alt, cls = '', eager = false) => src ? `<img src="${esc(src)}" alt="${esc(alt)}" class="${cls}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">` : '';

// ── API ──
// Human copy for anything that goes wrong between the phone and the server.
export const MSG = {
  network: 'CONNECTION DROPPED. WE HAVEN’T LOST YOUR ORDER. TRY AGAIN.',
  server: 'SOMETHING WENT WRONG ON OUR SIDE. TRY AGAIN IN A MOMENT.',
  busy: 'TOO MANY TRIES. GIVE IT A MINUTE.',
};
export class ApiError extends Error { constructor(message, status, code = '', data = null) { super(message); this.status = status; this.code = code; this.data = data; } }
export async function api(path, { method = 'GET', body, token, headers: extra, retries = method === 'GET' ? 1 : 0, timeout = 15000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const headers = { 'Content-Type': 'application/json', ...(extra || {}) };
      if (token) headers.Authorization = `Bearer ${token}`;
      const r = await fetch(`${CFG.apiBase || ''}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.success !== false) return d;
      if (r.status === 429) throw new ApiError(MSG.busy, 429);
      if (r.status >= 500 && attempt < retries) continue;
      // A server error shows its reason and code, so a live problem can be reported exactly.
      throw new ApiError(r.status >= 500 ? (d.error ? `${d.error} [${r.status}]` : `${MSG.server} [${r.status}]`) : (d.error || MSG.server), r.status, d.code || '', d);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (attempt < retries) { await new Promise(res => setTimeout(res, 600)); continue; }
      throw new ApiError(MSG.network, 0);
    } finally { clearTimeout(t); }
  }
}

// ── Settings (one document drives every phone/email/Instagram on the site) ──
let settingsP;
export const getSettings = () => (settingsP ||= api('/api/settings').then(d => d.settings).catch(() => ({})));
// The service charge the customer pays on top of anything paid online or by MoMo: a percentage of
// the bill, once per bill, capped (5%, at most GHS 100, unless management changed it). The Worker
// works it out and charges it; this only shows it before paying, so the total is no surprise.
// With the new payment rules on (lib/charge-rules.js, the same rules the Worker charges by): the
// customer's share of the 5% charge, and whether card / MoMo is offered at all for the bill.
let SC = { enabled: true, percent: 5, capPesewas: 10000 }, PR = null;
export const loadFee = () => getSettings().then(s => { if (s?.serviceCharge) SC = s.serviceCharge; PR = s?.payRules?.enabled ? s.payRules : null; return SC; });
export const feePct = () => Number(PR ? PR.percent : SC.percent);
// whole: the whole bill, when paying part of it (it decides the route).
export const feeOn = (pesewas, whole) => {
  if (PR) { const r = routeFor(pesewas, PR, { bandBillPesewas: whole }); return r.paystack ? r.paystack.customerSharePesewas : 0; }
  if (!SC.enabled) return 0; const raw = Math.round(Math.max(0, Number(pesewas) || 0) * Number(SC.percent || 0) / 100); return Number(SC.capPesewas) >= 0 ? Math.min(raw, Number(SC.capPesewas)) : raw;
};
// Card / MoMo through Paystack offered for this bill? (No, above the limit when the rules are on.)
export const paystackOk = (pesewas, whole) => !PR || !!routeFor(pesewas, PR, { bandBillPesewas: whole }).paystack;
export const paystackLimit = () => (PR ? Number(PR.paystackUpToPesewas) : null);
// The club's MoMo QR with this amount filled in (scan with a MoMo or bank app), or '' if not set.
export const walletQr = pesewas => (PR?.bigWalletQr ? ghqrFor(PR.bigWalletQr, pesewas) : '');
// The flat charge on a big bill paid by MoMo to the wallet (GHS 100).
export const bigFlat = () => (PR ? Number(PR.bigFlatPesewas || 0) : 0);
// Staff may record money received outside Paystack ("Paid another way": MoMo to the club, bank
// transfer, POS), unless the admin switched it off (owner's decision, 9 Dec 2026).
export const momoDirectOff = () => !!PR && PR.staffOutsideOk === false;
// What the customer adds on top when a bill above the Paystack limit is paid by MoMo or bank
// transfer outside Paystack: the flat charge (GHS 100), owed to EvolveIT. 0 otherwise.
export const outsideExtra = (method, whole) => (PR && PR.outsideBigFlat !== false && ['momo', 'bank'].includes(method) && Number(whole) > Number(PR.paystackUpToPesewas) ? Number(PR.bigFlatPesewas || 0) : 0);
// MoMo to the partner's wallet is offered: a bill above the Paystack limit, or Paystack down tonight.
export const walletOk = (pesewas, whole) => !!PR && (!paystackOk(pesewas, whole) || !!PR.paystackDownTonight);
// "Service charge (5%, capped at GHS 100)": the label wherever the charge is shown.
export const feeLabel = () => (PR ? 'Card / MoMo charge' : `Service charge (${feePct()}%${Number(SC.capPesewas) >= 0 ? `, capped at ${money(SC.capPesewas)}` : ''})`);
const digits = s => String(s || '').replace(/\D/g, '');
export const waLink = n => { const d = digits(n); return d ? `https://wa.me/${d.startsWith('0') ? '233' + d.slice(1) : d}` : ''; };
const handle = h => String(h || '').trim().replace(/^@/, '').replace(/^https?:\/\/[^/]+\//, '').replace(/\/$/, '');
export const igLink = h => (handle(h) ? `https://www.instagram.com/${handle(h)}/` : '');
export const fbLink = h => (handle(h) ? `https://www.facebook.com/${handle(h)}` : '');
export const ttLink = h => (handle(h) ? `https://www.tiktok.com/@${handle(h)}` : '');
// Every social account the site shows, in one place: [label, link, @handle]
export const socials = s => [['Instagram', igLink(s.instagram), s.instagram], ['Facebook', fbLink(s.facebook), s.facebook], ['TikTok', ttLink(s.tiktok), s.tiktok]]
  .filter(([, url]) => url).map(([name, url, h]) => [name, url, '@' + handle(h)]);
const SOCIAL_ICONS = {
  Instagram: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/></svg>',
  Facebook: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M14 8h3V4h-3a4 4 0 0 0-4 4v2H8v4h2v8h4v-8h3l1-4h-4V8.5a.5.5 0 0 1 .5-.5z"/></svg>',
  TikTok: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M16 3c.3 2.2 1.8 3.8 4 4v3.2c-1.5 0-2.9-.4-4-1.2v6.5a5.5 5.5 0 1 1-5.5-5.5l1 .1v3.3a2.3 2.3 0 1 0 1.3 2.1V3H16z"/></svg>',
};
// Clickable icon row for every social account that's set: "Follow us".
export const followRow = s => {
  const list = socials(s);
  return list.length ? `<div class="follow"><p class="kicker">Follow us</p><div class="follow-icons">${list.map(([name, url, h]) => `<a href="${esc(url)}" target="_blank" rel="noopener" aria-label="${name} ${esc(h)}" title="${name} ${esc(h)}">${SOCIAL_ICONS[name]}</a>`).join('')}</div><p class="foot-small">${esc(list[0][2])}</p></div>` : '';
};
export const mapLink = s => s.mapUrl || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.venue || 'SamRit Hotel Cape Coast')}`;

const WA_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 12 12 0 0 0 4.6 4c1.7.7 2.4.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>';

// The website look Media sets (Site settings → Look). The last one seen is kept on the phone so
// the next page opens in it straight away, then the saved one is applied once settings arrive.
const THEME_KEY = 'mem-theme';
const cachedTheme = () => { try { return JSON.parse(localStorage.getItem(THEME_KEY) || 'null'); } catch { return null; } };

export async function chrome(active = '') {
  const early = cachedTheme();
  if (early) applyTheme(early);
  const head = document.createElement('header');
  head.className = 'site-head';
  head.innerHTML = `<div class="wrap"><a class="logo" href="index.html" aria-label="Memories — home"><img src="assets/logo-sm.webp" alt="Memories" width="93" height="22"></a>
    <nav class="nav" aria-label="Main">${[['nights', 'Nights'], ['tables', 'Tables'], ['visit', 'Visit']].map(([k, l]) => `<a class="nav-${k}" href="${k}.html"${active === k ? ' aria-current="page"' : ''}>${l}</a>`).join('')}<span id="waSlot"></span><a class="nav-app" href="#" data-install hidden title="Install the Memories app">App</a><a class="get" href="nights.html">Get<span class="long"> tickets</span><span class="short">Tickets</span></a></nav></div>`;
  document.body.prepend(head);
  const foot = document.createElement('footer');
  foot.className = 'site-foot';
  document.body.append(foot);
  const s = await getSettings();
  if (s?.venue !== undefined) { applyTheme(s.theme || null); try { s.theme ? localStorage.setItem(THEME_KEY, JSON.stringify(s.theme)) : localStorage.removeItem(THEME_KEY); } catch { /* private mode */ } }
  if (s.whatsapp) $('#waSlot').outerHTML = `<a class="wa" href="${waLink(s.whatsapp)}" target="_blank" rel="noopener" aria-label="WhatsApp us">${WA_ICON}<span>WhatsApp</span></a>`;
  const items = [
    `<li><a href="${esc(mapLink(s))}" target="_blank" rel="noopener">${esc(s.venue || 'SamRit Hotel, Cape Coast')} ↗</a></li>`,
    s.whatsapp && `<li><a href="${waLink(s.whatsapp)}" target="_blank" rel="noopener">WhatsApp ${esc(s.whatsapp)}</a></li>`,
    s.phone && `<li><a href="tel:${digits(s.phone)}">${esc(s.phone)}</a></li>`,
    s.email && `<li><a href="mailto:${esc(s.email)}">${esc(s.email)}</a></li>`,
  ].filter(Boolean).join('');
  foot.innerHTML = `<div class="wrap foot-grid">
    <div><a class="logo" href="index.html"><img src="assets/logo-sm.webp" alt="Memories" width="110" height="26"></a><p class="foot-small" style="margin-top:14px">${esc(s.nightsLine || 'Friday + Saturday')} · ${esc(s.doorsLine || 'Doors 10PM')}</p>${followRow(s)}</div>
    <ul class="foot-list">${items}</ul>
    <ul class="foot-list"><li><a href="nights.html">Nights</a></li><li><a href="nights.html#calendar">Calendar</a></li><li><a href="tables.html">Tables</a></li><li><a href="private.html">Book an event</a></li><li><a href="#" data-install hidden>Get the Memories app</a></li><li><a href="member.html">My member pass</a></li><li><a href="find.html">Lost your ticket?</a></li><li><a href="installment.html">Pay the rest (pay in bits)</a></li></ul>
    <div><span class="age" title="Strictly 18 and over">18+</span><p class="foot-small" style="margin-top:10px">Strictly 18+.</p></div>
  </div>
  <div class="wrap foot-credit">© ${new Date().getFullYear()} Memories Night Club · ${CREDIT}</div>`;
  return s;
}

// ── Background video ──
// Only when the visitor hasn't asked their phone to save data or reduce motion: otherwise the
// still image (the poster) stays. Muted, looping, inline, never with controls or sound.
export const videoOk = () => !(navigator.connection?.saveData || matchMedia('(prefers-reduced-motion: reduce)').matches);
export const bgVideo = (src, poster = '') => `<video src="${esc(src)}" ${poster ? `poster="${esc(poster)}"` : ''} muted autoplay loop playsinline preload="metadata" aria-hidden="true" tabindex="-1"></video>`;

// ── Page metadata (title, description, canonical, Open Graph, structured data) ──
// Search engines that run scripts see these per page. Link previews on WhatsApp/Facebook don't run
// scripts and read the static tags in the HTML instead (see docs/OPEN_DECISIONS.md #16).
export function setMeta({ title, description, image, url }) {
  const put = (sel, make, attr, val) => { if (!val) return; let el = document.head.querySelector(sel); if (!el) { el = make(); document.head.append(el); } el.setAttribute(attr, val); };
  const meta = (key, name) => () => { const m = document.createElement('meta'); m.setAttribute(key, name); return m; };
  if (title) document.title = title;
  put('meta[name="description"]', meta('name', 'description'), 'content', description);
  put('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }), 'href', url);
  for (const [k, v] of [['og:title', title], ['og:description', description], ['og:image', image], ['og:url', url]]) put(`meta[property="${k}"]`, meta('property', k), 'content', v);
  if (title) put('meta[property="og:type"]', meta('property', 'og:type'), 'content', 'event');
}
// schema.org JSON-LD: data, not script (browsers don't execute this type, so the CSP allows it).
export function setJsonLd(data) {
  let el = document.head.querySelector('script[type="application/ld+json"]');
  if (!el) { el = document.createElement('script'); el.type = 'application/ld+json'; document.head.append(el); }
  el.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
}

// ── UI states ──
export const loading = text => `<div class="loading" role="status">${esc(text)}</div>`;
export function errorState(el, message, retry) {
  el.innerHTML = `<div class="state-msg"><h2 class="display">${esc(message.includes('CONNECTION') ? 'CONNECTION DROPPED.' : 'THAT DIDN’T WORK.')}</h2><p>${esc(message.includes('CONNECTION') ? 'Check your signal and try again.' : message)}</p>${retry ? '<button class="btn" data-retry>TRY AGAIN</button>' : '<a class="btn" href="index.html">BACK TO MEMORIES</a>'}</div>`;
  if (retry) $('[data-retry]', el).onclick = retry;
}
let toastT;
export function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200);
}

// Remember who's buying so a second purchase is one tap shorter (this device only).
export const remember = {
  get: () => { try { return JSON.parse(localStorage.getItem('mem-buyer') || '{}'); } catch { return {}; } },
  set: v => { try { localStorage.setItem('mem-buyer', JSON.stringify(v)); } catch { /* private mode */ } },
  clear: () => { try { localStorage.removeItem('mem-buyer'); } catch { /* private mode */ } },
  has: () => { const r = remember.get(); return !!(r.name || r.phone || r.email); },
};
// "Not you? Clear saved details": a small button that forgets this device's details and empties the
// given fields. Returns '' when nothing is saved.
export const forgetButton = () => (remember.has() ? '<button type="button" class="link forget" data-forget>Not you? Clear saved details</button>' : '');
export function bindForget(root, fields, onClear) {
  root.querySelectorAll('[data-forget]').forEach(b => b.onclick = () => {
    remember.clear();
    for (const id of fields) { const el = root.querySelector('#' + id); if (el) el.value = ''; }
    b.remove(); onClear?.(); toast('Saved details cleared from this phone.');
  });
}

// A checkout's claim: the secret that lets this browser (and only this one) open the
// tickets on the payment-return page. Kept per Paystack reference (and per pay-in-bits order code,
// so later top-ups from this phone carry it too); only the last few are kept.
export const claims = {
  get: ref => { try { return JSON.parse(localStorage.getItem('mem-claims') || '{}')[ref] || ''; } catch { return ''; } },
  set: (ref, claim) => {
    try {
      const all = Object.entries(JSON.parse(localStorage.getItem('mem-claims') || '{}')).filter(([k]) => k !== ref).slice(-19);
      localStorage.setItem('mem-claims', JSON.stringify(Object.fromEntries([...all, [ref, claim]])));
    } catch { /* private mode: the ticket link still comes by text */ }
  },
};

export async function shareUrl(title, url = location.href) {
  if (navigator.share) { try { await navigator.share({ title, url }); return; } catch { return; } }
  try { await navigator.clipboard.writeText(url); toast('LINK COPIED.'); } catch { toast(url); }
}
