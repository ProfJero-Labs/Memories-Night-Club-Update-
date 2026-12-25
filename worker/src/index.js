// Memories API — Cloudflare Worker. Firestore is the database; this Worker is the only thing that
// writes business data. See docs/ARCHITECTURE.md for the route map and role matrix.
import * as invites from './invites.js';
import { cors, ok, fail, reply, throttled, allowedOrigin } from './lib/http.js';
import { logError } from './lib/log.js';
import { verifyStaff, requireRole, ADMIN, CMS, MONEY, DOOR } from './lib/auth.js';
import { smsRequest } from './lib/notify.js';
import { commercialConfig } from './lib/fee.js';
import { getSettings, publicEvents, eventBundle, calendar, createPrivateRequest, publicTicket } from './public.js';
import { initiateTicket, initiateTable, initiatePaidTable, reserveTable, startInstallment, topupInstallment, lookupInstallments, textOrderCodes, textTicketLinks, resendTicketLink, startPhoneLookup, verifyPhoneLookup, NEUTRAL_PHONE_CODE, NEUTRAL_CODES, NEUTRAL_LINK, NEUTRAL_TICKETS, fulfill, checkoutStatus, forfeitStalePlans } from './checkout.js';
import { normalizePhone, normalizePlanCode } from './lib/util.js';
import { upsertRaffle, drawRaffle } from './raffle.js';
import { checkin, verifyTicket, doorSummary, doorSearch, seatTable, undoCheckin, doorPack, doorSync } from './door.js';
import * as admin from './admin.js';
import { restoreNov14Ticket } from './fixes/nov14-ticket.js';
import * as members from './members.js';
import * as gate from './gate.js';
import * as entries from './entries.js';
import { getDoc, readCache } from './lib/firestore.js';
import * as bar from './bar.js';
import * as promos from './promos.js';
import * as staffauth from './staffauth.js';
import { opsRoute } from './ops/router.js';
import { loadNight, bizDate } from './ops/common.js';
import { runAutopilot } from './ops/autopilot.js';
import * as momoPhone from './ops/momophone.js';
import { publicBill, startBillPayment, billCode, startBillWallet, claimBillTx } from './ops/tabs.js';
import { guestNight } from './ops/payments.js';
import { leaveReview } from './ops/reviews.js';
import { reconcilePayments, health } from './reconcile.js';
import * as Sentry from '@sentry/cloudflare';
import { sentryOptions, reportError, routeGroup, isCritical, clientError, securitySignal } from './lib/monitor.js';

const enc = new TextEncoder();
const fromHex = s => Uint8Array.from(String(s).match(/.{2}/g) || [], x => parseInt(x, 16));
const body = async req => { try { return await req.json(); } catch { return {}; } };
const tooMany = (req, env) => fail(req, env, 'Too many attempts. Wait a minute and try again.', 429);
const last = p => decodeURIComponent(p.split('/').pop());

async function paystackWebhook(req, env, ctx) {
  const raw = await req.text();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.PAYSTACK_SECRET_KEY), { name: 'HMAC', hash: 'SHA-512' }, false, ['verify']);
  const sig = req.headers.get('x-paystack-signature') || '';
  const valid = /^[0-9a-f]{128}$/i.test(sig) && await crypto.subtle.verify('HMAC', key, fromHex(sig), enc.encode(raw));
  if (!valid) { await later(ctx, securitySignal(env, 'webhook_forged')); return new Response('ignored', { status: 200 }); }
  const event = JSON.parse(raw);
  // fulfill() re-verifies with Paystack and is idempotent per reference, so redelivery is harmless.
  if (event.event === 'charge.success' && event.data?.reference) await fulfill(env, event.data.reference);
  return new Response('ok', { status: 200 });
}

// Work that must not delay (or be visible in) the response. Tests pass no ctx, so it's awaited there.
const later = async (ctx, promise) => { const p = Promise.resolve(promise).catch(e => logError('background task failed', e)); if (ctx?.waitUntil) ctx.waitUntil(p); else await p; };

async function route(req, env, ctx) {
  const u = new URL(req.url), p = u.pathname, m = req.method;

  // ── Public ──
  if (m === 'GET' && p === '/api/events') return ok(req, env, { events: await publicEvents(env) });
  if (m === 'GET' && p.startsWith('/api/events/')) { const d = await eventBundle(env, last(p)); return d ? ok(req, env, d) : fail(req, env, 'Event not found.', 404); }
  if (m === 'GET' && p === '/api/settings') { const s = await getSettings(env); delete s.closedDates; delete s.updatedAt; const { serviceCharge, routes } = await commercialConfig(env, s); delete s.serviceFeePercent; const { paystackSubaccount, paystackDown, ...payRules } = routes || {}; payRules.paystackDownTonight = !!(paystackDown?.date && paystackDown.date === bizDate()); return ok(req, env, { settings: { ...s, serviceCharge, payRules } }); }
  if (m === 'GET' && p === '/api/calendar') return ok(req, env, await calendar(env, Math.min(26, Math.max(1, Number(u.searchParams.get('weeks')) || 10))));
  // A promo code typed in: a strict limit per phone/IP, so codes can't be found by guessing.
  const codeThrottled = async b => !!b?.promoCode && await throttled(req, env, 'promo-code', 'strict');
  if (m === 'POST' && p === '/api/checkout/quote') { const b = await body(req); if (await throttled(req, env, 'quote', 'standard') || await codeThrottled(b)) return tooMany(req, env); return reply(req, env, await promos.quote(env, { ...b, code: b.promoCode })); }
  if (m === 'POST' && p === '/api/checkout/initiate') { const b = await body(req); if (await throttled(req, env, 'checkout', 'standard') || await codeThrottled(b)) return tooMany(req, env); return reply(req, env, await initiateTicket(env, b)); }
  if (m === 'POST' && p === '/api/table-reserve') { if (await throttled(req, env, 'checkout', 'standard')) return tooMany(req, env); return reply(req, env, await reserveTable(env, await body(req))); }
  if (m === 'POST' && p === '/api/table-checkout/initiate') { if (await throttled(req, env, 'checkout', 'standard')) return tooMany(req, env); return reply(req, env, await (env.TABLE_PAYMENTS === 'on' ? initiatePaidTable : initiateTable)(env, await body(req))); }
  if (m === 'POST' && p === '/api/installments/start') { const b = await body(req); if (await throttled(req, env, 'checkout', 'standard') || await codeThrottled(b)) return tooMany(req, env); return reply(req, env, await startInstallment(env, b)); }
  if (m === 'POST' && p === '/api/installments/topup') { if (await throttled(req, env, 'checkout', 'standard')) return tooMany(req, env); return reply(req, env, await topupInstallment(env, await body(req))); }
  if (m === 'GET' && p === '/api/installments/lookup') {
    const code = u.searchParams.get('code') || '';
    const phone = u.searchParams.get('phone') || '';
    // Code + the phone on the order. (Phone alone goes through a texted code: /phone-code.)
    if (await throttled(req, env, 'lookup', 'strict') || await throttled(req, env, 'lookup-code', 'strict', normalizePlanCode(code) || 'none') || await throttled(req, env, 'lookup-phone', 'strict', normalizePhone(phone) || 'none')) return tooMany(req, env);
    return ok(req, env, { plans: await lookupInstallments(env, { code, phone }) });
  }
  if (m === 'POST' && p === '/api/installments/phone-code') {
    const b = await body(req), ph = normalizePhone(b.phone);
    if (!ph) return fail(req, env, 'Use a Ghana number, e.g. 024 123 4567.');
    if (await throttled(req, env, 'phone-code', 'strict') || await throttled(req, env, 'phone-code-phone', 'strict', ph)) return tooMany(req, env);
    await later(ctx, startPhoneLookup(env, { phone: ph }));
    return ok(req, env, { message: NEUTRAL_PHONE_CODE });
  }
  if (m === 'POST' && p === '/api/installments/phone-verify') {
    const b = await body(req), ph = normalizePhone(b.phone);
    if (await throttled(req, env, 'phone-verify', 'strict') || await throttled(req, env, 'phone-verify-phone', 'strict', ph || 'none')) return tooMany(req, env);
    return reply(req, env, await verifyPhoneLookup(env, b));
  }
  if (m === 'POST' && p === '/api/installments/find') {
    const b = await body(req), ph = normalizePhone(b.phone);
    if (!ph) return fail(req, env, 'Use a Ghana number, e.g. 024 123 4567.');
    if (await throttled(req, env, 'find', 'strict') || await throttled(req, env, 'find-phone', 'strict', ph)) return tooMany(req, env);
    await later(ctx, textOrderCodes(env, { phone: ph }));
    return ok(req, env, { message: NEUTRAL_CODES });
  }
  if (m === 'POST' && p === '/api/tickets/find') {
    const b = await body(req), ph = normalizePhone(b.phone);
    if (!ph) return fail(req, env, 'Use a Ghana number, e.g. 024 123 4567.');
    if (await throttled(req, env, 'tickets-find', 'strict') || await throttled(req, env, 'tickets-find-phone', 'strict', ph)) return tooMany(req, env);
    await later(ctx, textTicketLinks(env, { phone: ph }));
    return ok(req, env, { message: NEUTRAL_TICKETS });
  }
  if (m === 'POST' && p === '/api/installments/resend-link') {
    const b = await body(req), ph = normalizePhone(b.phone), code = normalizePlanCode(b.planId);
    if (!ph || !code) return fail(req, env, 'Enter your order code and the phone number you used.');
    if (await throttled(req, env, 'resend', 'strict') || await throttled(req, env, 'resend-phone', 'strict', ph) || await throttled(req, env, 'resend-plan', 'strict', code)) return tooMany(req, env);
    await later(ctx, resendTicketLink(env, { planId: code, phone: ph }));
    return ok(req, env, { message: NEUTRAL_LINK });
  }
  if (m === 'POST' && p === '/api/checkout/verify') {
    if (await throttled(req, env, 'verify', 'standard')) return tooMany(req, env);
    const b = await body(req); if (!b.reference) return fail(req, env, 'Reference is required.');
    // Only the outcome: ticket links come from /api/checkout/status, and only with the buyer's claim.
    const r = await fulfill(env, String(b.reference));
    return ok(req, env, { status: r.status, kind: r.kind, error: r.error, planComplete: r.planComplete });
  }
  if (m === 'GET' && p === '/api/checkout/status') {
    const r = u.searchParams.get('reference'); if (!r) return fail(req, env, 'Reference is required.');
    if (await throttled(req, env, 'verify', 'standard')) return tooMany(req, env);
    const d = await checkoutStatus(env, r, req.headers.get('X-Checkout-Claim') || ''); return d ? ok(req, env, d) : fail(req, env, 'Not found.', 404);
  }
  if (m === 'GET' && p.startsWith('/api/tickets/')) {
    if (await throttled(req, env, 'ticket', 'standard')) return tooMany(req, env);
    const t = await publicTicket(env, last(p)); return t ? ok(req, env, { ticket: t }) : fail(req, env, 'Ticket not found.', 404);
  }
  if (m === 'GET' && p.startsWith('/api/verify/')) { if (await throttled(req, env, 'ticket', 'standard')) return tooMany(req, env); return ok(req, env, await verifyTicket(env, last(p))); }
  if (m === 'POST' && p === '/api/invite-request') { if (await throttled(req, env, 'invite-request', 'strict')) return tooMany(req, env); return reply(req, env, await invites.requestInvite(env, await body(req))); }
  if (m === 'POST' && p === '/api/private-requests') { if (await throttled(req, env, 'private', 'strict')) return tooMany(req, env); return reply(req, env, await createPrivateRequest(env, await body(req))); }
  if (m === 'POST' && p === '/api/paystack/webhook') return paystackWebhook(req, env, ctx);
  // ── Public bar menu (no auth, no station token) ──
  if (m === 'GET' && p === '/api/menu') { if (await throttled(req, env, 'menu', 'standard')) return tooMany(req, env); return reply(req, env, await bar.publicMenu(env)); }
  // ── Scan to order (guests at the bar) ──
  if (m === 'GET' && p === '/api/guest/menu') { if (await throttled(req, env, 'menu', 'standard')) return tooMany(req, env); return reply(req, env, await bar.guestMenu(env, u.searchParams.get('station'))); }
  if (m === 'POST' && p === '/api/guest/counter/checkout') { if (await throttled(req, env, 'checkout', 'standard')) return tooMany(req, env); return reply(req, env, await bar.counterCheckout(env, await body(req))); }
  // A customer's review (no sign-in; rate limited).
  if (m === 'POST' && p === '/api/guest/review') { if (await throttled(req, env, 'review', 'strict')) return tooMany(req, env); return reply(req, env, await leaveReview(env, await body(req))); }
  // A QR customer's night: everything paid tonight from their phone (their order id is the key).
  if (m === 'GET' && p.startsWith('/api/guest/counter-night/')) {
    if (await throttled(req, env, 'counter-poll', 'standard')) return tooMany(req, env);
    const n = await guestNight(env, last(p)); return n ? ok(req, env, n) : fail(req, env, 'Order not found.', 404);
  }
  if (m === 'GET' && p.startsWith('/api/guest/counter/')) {
    if (await throttled(req, env, 'counter-poll', 'standard')) return tooMany(req, env);
    const o = await bar.guestOrder(env, last(p), r => fulfill(env, r)); return o ? ok(req, env, o) : fail(req, env, 'Order not found.', 404);
  }
  if (m === 'GET' && p.startsWith('/api/guest/receipt/')) {
    if (await throttled(req, env, 'ticket', 'standard')) return tooMany(req, env);
    const r = await bar.receipt(env, last(p)); return r ? ok(req, env, { receipt: r }) : fail(req, env, 'Receipt not found.', 404);
  }
  // ── Member pass (the member's own phone) ──
  if (m === 'POST' && p === '/api/members/activate') {
    if (await throttled(req, env, 'pass-activate', 'strict')) return tooMany(req, env);
    return reply(req, env, await members.activatePass(env, await body(req), req.headers.get('CF-Connecting-IP')));
  }
  if (m === 'POST' && p === '/api/members/pass-status') { if (await throttled(req, env, 'pass-status', 'standard')) return tooMany(req, env); return ok(req, env, await members.passStatus(env, (await body(req)).qr)); }
  if (m === 'GET' && p === '/api/health') return health(req, env);
  if (m === 'POST' && p === '/api/client-error') { if (await throttled(req, env, 'client-error', 'strict')) return tooMany(req, env); return reply(req, env, await clientError(req, env, allowedOrigin)); }

  // ── The MoMo phone (the business phone with the wallet SIM): pairing, then signed calls only ──
  if (m === 'POST' && p.startsWith('/api/momo-phone/')) {
    if (p === '/api/momo-phone/pair') { if (await throttled(req, env, 'momo-pair', 'strict')) return tooMany(req, env); return reply(req, env, await momoPhone.pairPhone(env, await body(req))); }
    const raw = await req.text();
    const device = await momoPhone.verifyPhone(env, req, raw);
    if (!device) return fail(req, env, 'Not a paired phone, or the signature is wrong.', 401);
    let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return fail(req, env, 'Bad message.', 400); }
    if (p === '/api/momo-phone/ping') return reply(req, env, await momoPhone.phonePing(env, device));
    if (p === '/api/momo-phone/texts') return reply(req, env, await momoPhone.phoneTexts(env, device, b));
    return fail(req, env, 'Not found.', 404);
  }

  // ── A customer's bill (from their waiter): the link is the key; it can only read and pay ──
  if (p.startsWith('/api/guest/bill/')) {
    if (await throttled(req, env, 'bill', 'standard')) return tooMany(req, env);
    const parts = p.split('/'), token = parts[4];
    if (m === 'GET' && parts.length === 5) return reply(req, env, await publicBill(env, token));
    if (m === 'POST' && parts[5] === 'pay') return reply(req, env, await startBillPayment(env, token, await body(req)));
    if (m === 'POST' && parts[5] === 'wallet') return reply(req, env, await startBillWallet(env, token, await body(req)));
    if (m === 'POST' && parts[5] === 'claim') { if (await throttled(req, env, 'bill-code', 'strict', token)) return tooMany(req, env); return reply(req, env, await claimBillTx(env, token, await body(req))); }
    if (m === 'POST' && parts[5] === 'code') { if (await throttled(req, env, 'bill-code', 'strict', token)) return tooMany(req, env); return reply(req, env, await billCode(env, token, await body(req))); }
  }

  // ── Staff sign-in with phone + PIN (public; strict limits per address and per phone) ──
  if (m === 'POST' && p.startsWith('/api/staff-auth/')) {
    const b = await body(req), ph = normalizePhone(b.phone) || 'none', ip = req.headers.get('CF-Connecting-IP');
    // Per address: generous (a whole team signs in on the club's Wi-Fi). Per phone: strict, plus the PIN lockout.
    if (await throttled(req, env, 'staff-auth', 'standard') || await throttled(req, env, 'staff-auth-phone', 'strict', ph)) return tooMany(req, env);
    if (p === '/api/staff-auth/sign-in') return reply(req, env, await staffauth.signInWithPin(env, b, ip));
    if (p === '/api/staff-auth/send-pin') return reply(req, env, await staffauth.sendNewPin(env, b));
    return fail(req, env, 'Not found.', 404);
  }

  // ── Staff (Firebase ID token with a role claim) ──
  if (!p.startsWith('/api/admin/') && !p.startsWith('/api/ops/') && !p.startsWith('/api/members/door/') && !p.startsWith('/api/bar/') && !['/api/members/my-pass', '/api/members/my-gate'].includes(p) && !p.startsWith('/api/door/gate/') && !['/api/checkin', '/api/checkin/undo', '/api/door/events', '/api/door/summary', '/api/door/search', '/api/door/pack', '/api/door/sync', '/api/door/let-in', '/api/door/let-in/undo', '/api/send-sms', '/api/balance'].includes(p)) return fail(req, env, 'Not found.', 404);
  const user = await verifyStaff(req, env);
  if (!user) return fail(req, env, 'Sign in again.', 401);
  if (m === 'GET' && p === '/api/ops/me') return reply(req, env, await staffauth.whoAmI(env, user));
  if (m === 'POST' && p === '/api/ops/change-pin') return reply(req, env, await staffauth.changeMyPin(env, user, await body(req)));
  // A waiter waiting on the MoMo prompt they sent when closing a tab: asks Paystack, records it once paid.
  if (m === 'GET' && p === '/api/ops/tabs/charge') {
    if (!requireRole(user, ['superAdmin', 'director', 'manager', 'waitStaff', 'eventManager'])) return fail(req, env, 'Forbidden.', 403);
    const ref = new URL(req.url).searchParams.get('ref') || '', pc = ref ? await getDoc(env, 'pending_checkouts', ref) : null;
    if (!pc || pc.fields.kind !== 'tab' || !pc.fields.prompt) return fail(req, env, 'Not found.', 404);
    const r = await fulfill(env, ref), t = await getDoc(env, 'tabs', pc.fields.tabId);
    return ok(req, env, { status: r.status, error: r.error, tabStatus: t?.fields?.status || '' });
  }
  if (p.startsWith('/api/ops/')) {
    // The list screens every phone keeps refreshing read through a short shared cache (lib/firestore.js);
    // the page sends x-fresh right after its own change so the person who acted sees it at once.
    const run = () => opsRoute(m, p, new URL(req.url), {}, env, user);
    const r = m === 'GET' && CACHED_SCREENS.has(p) && env.READ_CACHE !== 'off' ? await readCache({ fresh: req.headers.get('x-fresh') === '1', ttl: SCREEN_TTL[p] }, run) : await opsRoute(m, p, new URL(req.url), m === 'POST' ? await body(req) : {}, env, user);
    if (r !== undefined) return reply(req, env, r);
    return fail(req, env, 'Not found.', 404);
  }

  if (m === 'POST' && p === '/api/checkin') {
    if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'checkin', 'standard')) return tooMany(req, env);
    const b = await body(req);
    if (b.table) { if (!b.eventId) return ok(req, env, { valid: false, code: 'no_event', message: 'PICK TONIGHT’S NIGHT FIRST' }); return ok(req, env, await seatTable(env, user, String(b.eventId), b.table)); }
    if (!b.token && !b.code) return fail(req, env, 'Scan or enter a ticket.');
    return ok(req, env, await checkin(env, b.token || '', user, { eventId: b.eventId || null, code: b.code || null }));
  }
  if (m === 'POST' && p === '/api/checkin/undo') {
    if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'checkin', 'standard')) return tooMany(req, env);
    return reply(req, env, await undoCheckin(env, user, (await body(req)).checkinId));
  }
  // ── The bar's screen ──
  if (m === 'GET' && p === '/api/bar/queue') return reply(req, env, await bar.barQueue(env, user, u.searchParams.get('stationId')));
  if (m === 'POST' && p === '/api/bar/order') return reply(req, env, await bar.barUpdate(env, user, await body(req)));
  if (m === 'POST' && p === '/api/bar/station-open') return reply(req, env, await bar.setStationOpen(env, user, await body(req)));
  // ── A staff member's own pass and gate code (their sign-in is the proof) ──
  if (m === 'POST' && p === '/api/members/my-pass') return reply(req, env, await members.staffPass(env, user, await body(req)));
  if (m === 'GET' && p === '/api/members/my-gate') return reply(req, env, await members.myGate(env, user));
  // ── Members at the gate ──
  if (m === 'POST' && p.startsWith('/api/members/door/')) {
    if (await throttled(req, env, 'member-door', 'standard')) return tooMany(req, env);
    const b = await body(req), ip = req.headers.get('CF-Connecting-IP');
    if (p === '/api/members/door/request-code' || p === '/api/members/door/send-code') return reply(req, env, await members.doorRequestCode(env, user, b.phone));
    if (p === '/api/members/door/confirm') return reply(req, env, await members.doorConfirmCode(env, user, b, ip));
    if (p === '/api/members/door/manual') return reply(req, env, await members.doorManualAdmit(env, user, b));
    if (p === '/api/members/door/reentry') return reply(req, env, await members.doorReentry(env, user, b));
  }
  // ── The gate: selling tickets and tables, checking anyone by phone (see gate.js) ──
  if (p.startsWith('/api/door/gate/')) {
    if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403);
    const q = k => u.searchParams.get(k);
    if (m === 'GET' && p === '/api/door/gate/night') return reply(req, env, await gate.gateNightView(env, user, q('eventId')));
    if (m === 'GET' && p === '/api/door/gate/counts') return reply(req, env, await gate.gateCounts(env, user, q('eventId')));
    if (m === 'GET' && p === '/api/door/gate/check') {
      if (await throttled(req, env, 'door-search', 'standard')) return tooMany(req, env);
      return reply(req, env, await gate.gateCheck(env, user, { eventId: q('eventId'), phone: q('phone'), code: q('code') }));
    }
    // A MoMo sale waiting for the customer to approve: checked with Paystack each time it's asked.
    if (m === 'GET' && p.startsWith('/api/door/gate/sale/')) {
      if (!requireRole(user, gate.GATE_SELLERS)) return fail(req, env, 'Forbidden.', 403);
      const ref = last(p), pc = await getDoc(env, 'pending_checkouts', ref);
      if (!pc || pc.fields.kind !== 'gate') return fail(req, env, 'Not found.', 404);
      return ok(req, env, await fulfill(env, ref));
    }
    if (m === 'POST') {
      const b = await body(req);
      if (p === '/api/door/gate/sell') { if (await throttled(req, env, 'gate-sell', 'standard')) return tooMany(req, env); return reply(req, env, await gate.gateSell(env, b, user)); }
      if (p === '/api/door/gate/hold') return reply(req, env, await gate.gateHold(env, b, user));
      if (p === '/api/door/gate/release') return reply(req, env, await gate.gateRelease(env, b, user));
      if (p === '/api/door/gate/report') return reply(req, env, await gate.gateReport(env, b, user));
      if (p === '/api/door/gate/table-guest/request') { if (await throttled(req, env, 'member-door', 'standard')) return tooMany(req, env); return reply(req, env, await gate.tableGuestRequest(env, b, user)); }
      if (p === '/api/door/gate/table-guest/confirm') { if (await throttled(req, env, 'member-door', 'standard')) return tooMany(req, env); return reply(req, env, await gate.tableGuestConfirm(env, b, user)); }
    }
    return fail(req, env, 'Not found.', 404);
  }
  if (m === 'GET' && p === '/api/door/summary') { if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403); return reply(req, env, await doorSummary(env, user, u.searchParams.get('eventId'))); }
  if (m === 'GET' && p === '/api/door/search') {
    if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'door-search', 'standard')) return tooMany(req, env);
    return reply(req, env, await doorSearch(env, user, u.searchParams.get('eventId'), u.searchParams.get('q')));
  }
  if (m === 'GET' && p === '/api/door/pack') { if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403); return reply(req, env, await doorPack(env, user, u.searchParams.get('eventId'))); }
  if (m === 'POST' && p === '/api/door/sync') {
    if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'checkin', 'standard')) return tooMany(req, env);
    const b = await body(req);
    return reply(req, env, await doorSync(env, user, b.eventId, b.items));
  }
  // Someone let in with no ticket (guest list, crew, an organiser's outside ticket): counted, with a reason.
  if (m === 'POST' && (p === '/api/door/let-in' || p === '/api/door/let-in/undo')) {
    if (!requireRole(user, entries.COUNTERS)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'checkin', 'standard')) return tooMany(req, env);
    const b = await body(req);
    return reply(req, env, p === '/api/door/let-in' ? await entries.letIn(env, user, b) : await entries.undoLetIn(env, user, b));
  }
  if (m === 'GET' && p === '/api/door/events') { if (!requireRole(user, DOOR)) return fail(req, env, 'Forbidden.', 403); return ok(req, env, await admin.doorEvents(env, user)); }
  if ((p === '/api/send-sms' || p === '/api/admin/sms/send') && m === 'POST') {
    if (!requireRole(user, MONEY)) return fail(req, env, 'Forbidden.', 403);
    if (await throttled(req, env, 'sms', 'strict')) return tooMany(req, env);
    const r = await smsRequest(env, '/send-sms', { method: 'POST', body: await req.text() });
    return new Response(await r.text(), { status: r.status, headers: { ...cors(req, env), 'Content-Type': 'application/json' } });
  }
  if ((p === '/api/balance' || p === '/api/admin/sms/balance') && m === 'GET') {
    if (!requireRole(user, MONEY)) return fail(req, env, 'Forbidden.', 403);
    const r = await smsRequest(env, '/balance', { method: 'GET' });
    return new Response(await r.text(), { status: r.status, headers: { ...cors(req, env), 'Content-Type': 'application/json' } });
  }

  if (m === 'GET' && p === '/api/admin/me') return ok(req, env, { uid: user.uid, email: user.email || '', role: user.admin === true ? 'superAdmin' : user.role });
  if (m === 'GET' && p === '/api/admin/overview') return reply(req, env, await admin.adminOverview(env, user));
  if (m === 'GET' && p === '/api/admin/events') return reply(req, env, await admin.listEvents(env, user));
  if (m === 'GET' && p.startsWith('/api/admin/events/')) return reply(req, env, await admin.eventDetail(env, last(p), user));
  if (m === 'POST' && p === '/api/admin/events') return reply(req, env, await admin.upsertEvent(env, await body(req), user));
  if (m === 'DELETE' && p.startsWith('/api/admin/events/')) return reply(req, env, await admin.deleteEvent(env, last(p), user));
  const catalog = { 'ticket-types': 'ticket_types', 'table-packages': 'table_packages', bottles: 'bottles' };
  for (const [slug, col] of Object.entries(catalog)) {
    if (m === 'POST' && p === `/api/admin/${slug}`) return reply(req, env, await admin.upsertCatalog(env, col, await body(req), user));
    if (m === 'DELETE' && p.startsWith(`/api/admin/${slug}/`)) return reply(req, env, await admin.deleteCatalog(env, col, last(p), user));
  }
  if (m === 'GET' && p === '/api/admin/bottles') return reply(req, env, await admin.listBottles(env, user));
  if (m === 'GET' && p === '/api/admin/orders') return reply(req, env, await admin.listOrders(env, { eventId: u.searchParams.get('eventId'), kind: u.searchParams.get('kind') }, user));
  if (m === 'POST' && p === '/api/admin/comps') return reply(req, env, await admin.issueComp(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/invites/nights') return reply(req, env, await invites.inviteNights(env, user));
  if (m === 'GET' && p === '/api/admin/invites/contacts') return reply(req, env, await invites.guestContacts(env, user));
  if (m === 'POST' && p === '/api/admin/invites/settings') return reply(req, env, await invites.saveInvitation(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/invites/decide') return reply(req, env, await invites.decideRequests(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/invites/remind') return reply(req, env, await invites.remindInvites(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/invites') return reply(req, env, await invites.sendInvites(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/invites') return reply(req, env, await invites.invitesFor(env, user, u.searchParams.get('eventId')));
  if (m === 'POST' && p === '/api/admin/raffles') return reply(req, env, await upsertRaffle(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/raffle/draw') { if (await throttled(req, env, 'draw', 'strict')) return tooMany(req, env); return reply(req, env, await drawRaffle(env, await body(req), user)); }
  if (m === 'GET' && p === '/api/admin/requests') return reply(req, env, await admin.listRequests(env, user));
  if (m === 'POST' && p.startsWith('/api/admin/requests/')) return reply(req, env, await admin.updatePrivateRequest(env, last(p), await body(req), user));
  if (m === 'GET' && p === '/api/admin/refunds') return reply(req, env, await admin.listRefunds(env, user));
  if (m === 'POST' && p === '/api/admin/refunds/mark') return reply(req, env, await admin.markRefunded(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/installments') return reply(req, env, await admin.adminInstallments(env, user));
  if (m === 'POST' && p === '/api/admin/installments/resend-sms') { if (await throttled(req, env, 'sms', 'strict')) return tooMany(req, env); return reply(req, env, await admin.resendInstallmentSms(env, await body(req), user)); }
  if (m === 'GET' && p === '/api/admin/settings') { if (!requireRole(user, CMS)) return fail(req, env, 'Forbidden.', 403); return ok(req, env, { settings: await getSettings(env) }); }
  if (m === 'POST' && p === '/api/admin/settings') return reply(req, env, await admin.updateSettings(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/organisers') return reply(req, env, await admin.listOrganisers(env, user));
  if (m === 'GET' && p === '/api/admin/staff') return reply(req, env, await admin.listStaff(env, user));
  if (m === 'GET' && p === '/api/admin/people') return reply(req, env, await staffauth.listStaffPeople(env, user));
  if (m === 'POST' && p === '/api/admin/people/add') return reply(req, env, await staffauth.addStaffPerson(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/people/update') return reply(req, env, await staffauth.updateStaffPerson(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/people/reset-pin') return reply(req, env, await staffauth.resetStaffPin(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/people/send-pins') return reply(req, env, await staffauth.sendStarterPins(env, user));
  if (m === 'POST' && p === '/api/admin/people/remove') return reply(req, env, await staffauth.removeStaffPerson(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/set-role') return reply(req, env, await admin.setRole(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/staff/invite') {
    if (await throttled(req, env, 'invite', 'strict')) return tooMany(req, env);
    return reply(req, env, await admin.inviteStaff(env, await body(req), user));
  }
  if (m === 'GET' && p === '/api/admin/organiser/overview') return reply(req, env, await admin.organiserOverview(env, user));

  if (m === 'GET' && p === '/api/admin/bar-setup') return reply(req, env, await bar.barSetup(env, user));
  if (m === 'POST' && p === '/api/admin/bar-stations') return reply(req, env, await bar.upsertStation(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/menu-items') return reply(req, env, await bar.upsertMenuItem(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/members') return reply(req, env, await members.listMembers(env, user));
  if (m === 'POST' && p === '/api/admin/members') return reply(req, env, await members.upsertMember(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/promos') return reply(req, env, await promos.listPromos(env, user, new URL(req.url).searchParams.get('eventId')));
  if (m === 'POST' && p === '/api/admin/promos') return reply(req, env, await promos.upsertPromo(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/members/link-staff') return reply(req, env, await members.linkAllStaff(env, user));
  if (m === 'POST' && p === '/api/admin/members/delete') return reply(req, env, await members.deleteMember(env, await body(req), user));
  if (m === 'POST' && p === '/api/admin/members/activation') return reply(req, env, await members.createActivation(env, await body(req), user));
  if (m === 'GET' && p === '/api/admin/attendance') return reply(req, env, await members.attendance(env, { days: u.searchParams.get('days'), memberId: u.searchParams.get('memberId') }, user));
  if (m === 'GET' && p === '/api/admin/system') return reply(req, env, await admin.systemStatus(env, user));
  if (m === 'GET' && p === '/api/admin/payments') return reply(req, env, await admin.listPendingCheckouts(env, { sinceMs: Number(u.searchParams.get('sinceMs')) || 0 }, user));

  // ── What outside organisers earn (the 150-ticket deal) ──
  if (m === 'GET' && p === '/api/admin/organiser-earnings') return reply(req, env, await entries.earningsList(env, user));
  if (m === 'POST' && p === '/api/admin/organiser-deal') return reply(req, env, await entries.setDeal(env, user, await body(req)));
  if (m === 'POST' && p === '/api/admin/organiser-earnings/lock') return reply(req, env, await entries.lockEarnings(env, user, await body(req)));
  // ── Settlements ──
  if (m === 'POST' && p === '/api/admin/settlements') return reply(req, env, await admin.recordSettlement(env, await body(req), user));
  if (m === 'GET'  && p === '/api/admin/settlements') return reply(req, env, await admin.listSettlements(env, { organizerId: u.searchParams.get('organizerId'), eventId: u.searchParams.get('eventId') }, user));

  return fail(req, env, 'Not found.', 404);
}

// Read-only list screens that phones keep refreshing (see readCache in lib/firestore.js).
const CACHED_SCREENS = new Set(['/api/ops/sales', '/api/ops/sales/list', '/api/ops/approvals', '/api/ops/tabs', '/api/ops/stock/to-explain', '/api/ops/wallet', '/api/ops/money', '/api/ops/to-approve', '/api/ops/alerts', '/api/ops/bar/rounds', '/api/ops/bar/waiters', '/api/ops/products', '/api/ops/tables', '/api/ops/accounts']);
// How long each list screen's reads are shared: short where people wait for something to appear
// (the bar's queue, the tabs, a MoMo payment), longer for the figures nobody watches second by second.
// Set READ_CACHE=off on the Worker to turn all of this off.
const SCREEN_TTL = { '/api/ops/bar/rounds': 6e3, '/api/ops/tabs': 8e3, '/api/ops/wallet': 8e3, '/api/ops/bar/waiters': 15e3, '/api/ops/products': 15e3, '/api/ops/tables': 20e3, '/api/ops/sales': 20e3, '/api/ops/sales/list': 20e3, '/api/ops/approvals': 20e3, '/api/ops/stock/to-explain': 30e3, '/api/ops/money': 30e3, '/api/ops/to-approve': 30e3, '/api/ops/alerts': 30e3, '/api/ops/accounts': 30e3 };
const STAFF_PATH = /^\/api\/(admin|ops|checkin|door|members\/door|bar)(\/|$)|^\/api\/(send-sms|balance)$/;
const handler = {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
    try {
      // The night that's open now (the club closes when it closes): read once for this request.
      if (new URL(req.url).pathname.startsWith('/api/')) await loadNight(env);
      const res = await route(req, env, ctx);
      // Probing looks like a run of refusals from one address; a guest having a bad night doesn't.
      const ip = req.headers.get('CF-Connecting-IP') || 'unknown', path = new URL(req.url).pathname;
      if ((res.status === 401 || res.status === 403) && STAFF_PATH.test(path)) await later(ctx, securitySignal(env, 'staff_denied', ip));
      else if (res.status === 429) await later(ctx, securitySignal(env, 'rate_limited', ip));
      return res;
    }
    catch (e) {
      const path = new URL(req.url).pathname;
      logError('request failed', `${req.method} ${path}`, e);
      // Sentry gets every unexpected error; a payment-path failure also texts the team (throttled).
      await later(ctx, reportError(env, `${req.method} ${routeGroup(path)}`, e, { critical: isCritical(path) }));
      // Say why (short, no secrets in these messages), so a live problem can be found at once.
      // Staff see the reason; a guest sees only a short code (never the cause or anyone's details),
      // enough to tell what's wrong: 429 the database's limit, 401/403 its key, 5xx its outage.
      const why = STAFF_PATH.test(path) ? ` (${String(e?.message || e).replace(/\s+/g, ' ').replace(/(sk|pk)_(live|test)_\w+/g, '…').slice(0, 160)})` : ` (code ${Number(e?.status) || 500})`;
      return fail(req, env, `Something went wrong on our side${why}. Try again.`, 500);
    }
  },
  async scheduled(event, env, ctx) {
    await loadNight(env);
    // Two crons (wrangler.toml): every 10 minutes the payment reconciliation, daily the forfeit sweep.
    if (event.cron === '*/10 * * * *') {
      ctx.waitUntil(reconcilePayments(env, event.scheduledTime));
      // The autopilot: MoMo waiting alerts, a forgotten night closing itself, the 10AM report and
      // the midday sign-off reminder (ops/autopilot.js). Nothing depends on one person.
      ctx.waitUntil(runAutopilot(env, event.scheduledTime).catch(e => { logError('autopilot failed', e); return reportError(env, 'cron.autopilot', e); }));
      // One-time: put back the 14 Nov ticket deleted by mistake (src/fixes/nov14-ticket.js).
      ctx.waitUntil(restoreNov14Ticket(env).catch(e => { logError('restoreNov14Ticket failed', e); return reportError(env, 'cron.restoreNov14Ticket', e); }));
    }
    else ctx.waitUntil(forfeitStalePlans(env).catch(e => { logError('forfeitStalePlans failed', e); return reportError(env, 'cron.forfeitStalePlans', e); }));
  },
};

// Sentry wraps the handler only when SENTRY_DSN is set (and a real execution context exists), so
// without a DSN the Worker runs exactly as before and the tests exercise the bare handler.
const instrumented = Sentry.withSentry(sentryOptions, handler);
export default {
  fetch: (req, env, ctx) => (env.SENTRY_DSN && ctx ? instrumented.fetch(req, env, ctx) : handler.fetch(req, env, ctx)),
  scheduled: (event, env, ctx) => (env.SENTRY_DSN && ctx ? instrumented.scheduled(event, env, ctx) : handler.scheduled(event, env, ctx)),
};

// Exposed for the test suite.
export { checkin, verifyTicket, drawRaffle, upsertRaffle, forfeitStalePlans, getSettings, calendar, createPrivateRequest, eventBundle, publicTicket };
export { reconcilePayments, health };
export { fulfillTicket, fulfillTable, fulfillInstallment, startInstallment, topupInstallment, initiateTicket, initiateTable, startInstallmentTopup, lookupInstallments, textTicketLinks } from './checkout.js';
export { withTransaction, listDocs, queryWhere } from './lib/firestore.js';
export { requireRole } from './lib/auth.js';
export { rateLimited } from './lib/http.js';
export { setRole, inviteStaff, recordSettlement, listSettlements, listPendingCheckouts, organiserOverview, updateSettings, updatePrivateRequest, adminInstallments, issueComp, upsertEvent, upsertCatalog, adminOverview, listEvents, listOrders } from './admin.js';