// Every entry at the door, and what an outside organiser earns from their night.
//
// Entries
// -------
// Tickets (online, bought at the gate, comps) are counted from the tickets themselves. Everyone
// else who walks in is counted here, with one tap at the door and a reason:
//   door_entries/{id}  eventId, reason, count, note, phoneHint, at, by, byName, offline?, undoneAt?
// so the night's total is everyone who came in, paid or not.
//
// The organiser's deal (owner's rule, 17 Dec 2026)
// ------------------------------------------------
// An outside organiser gets 100% of the ticket proceeds when they sell at least 150 tickets through
// the club's system (online or at the gate). Below that, or when they sell outside the system, they
// get 90%. Each night carries its own deal (target and the two rates) so a different deal can be
// agreed; nights without one get the defaults below.
//   Proceeds = ticket money taken through the system, less EvolveIT's part recorded on each order.
//   Tables are not part of it.
//   Tickets the organiser sold outside the system are counted at the door (reason "outside"). The
//   club never holds that money, so the club's part of it (100% − the lower rate, 10% by default)
//   is owed by the organiser and taken off what the club pays them.
// The figures are an estimate until a manager locks the night; locking keeps them as they were, so
// a later change to the deal or a late refund never rewrites what was agreed. Payments to the
// organiser are the existing settlements (with the night's eventId).
import { getDoc, setDoc, listDocs, queryWhere } from './lib/firestore.js';
import { now, id, clean, normalizePhone, nightKey } from './lib/util.js';
import { bizDate } from './ops/common.js';
import { requireRole, uidOf } from './lib/auth.js';

export const DEAL_DEFAULTS = { target: 150, highPct: 100, lowPct: 90 };
export const REASONS = {
  guestlist: 'Guest list',
  guest: 'Organiser’s guest',
  crew: 'Artist, DJ or crew',
  outside: 'Ticket sold outside the system',
  other: 'Other',
};
// Club staff count the free entries. The organiser doesn't: what they owe depends on these counts.
export const COUNTERS = ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff'];
const BOSSES = ['superAdmin', 'director', 'manager'];
export const EARNINGS_VIEW = ['superAdmin', 'director', 'manager', 'finance'];
export const UNDO_MINUTES = 2;
const MAX_COUNT = 20;
const FORBIDDEN = { error: 'You can’t do that with your role.', status: 403 };
const audit = (env, user, action, data) => setDoc(env, 'audit_logs', id(), { action, actorUid: uidOf(user) || null, actorName: user?.name || '', ...data, timestamp: now() });
const heads = xs => xs.reduce((n, t) => n + Number(t.admitCount || 1), 0);
const sum = (xs, f) => xs.reduce((n, x) => n + Number(f(x) || 0), 0);
const isOrganiserNight = ev => !!(ev?.organiserId || (ev?.organiserIds || []).length);

// The deal on a night, with the defaults filled in.
export function dealOf(ev) {
  const d = ev?.deal || {};
  const int = (v, lo, hi, dflt) => (Number.isInteger(Number(v)) && v !== '' && v !== null && Number(v) >= lo && Number(v) <= hi ? Number(v) : dflt);
  const target = int(d.target, 1, 100000, DEAL_DEFAULTS.target);
  const highPct = int(d.highPct, 0, 100, DEAL_DEFAULTS.highPct);
  const lowPct = Math.min(highPct, int(d.lowPct, 0, 100, DEAL_DEFAULTS.lowPct));
  const outsidePricePesewas = int(d.outsidePricePesewas, 0, 1e9, 0);
  return { target, highPct, lowPct, outsidePricePesewas };
}

// Clean a deal typed in the control room (stored on the event).
export function cleanDeal(b) {
  if (!b || typeof b !== 'object') return null;
  const n = v => (v === '' || v === null || v === undefined ? null : Number(v));
  const t = n(b.target), hi = n(b.highPct), lo = n(b.lowPct), op = n(b.outsidePricePesewas);
  if (t !== null && !(Number.isInteger(t) && t >= 1 && t <= 100000)) return { error: 'The ticket target must be a whole number, 1 or more.' };
  for (const [v, w] of [[hi, 'The full rate'], [lo, 'The lower rate']]) if (v !== null && !(Number.isInteger(v) && v >= 0 && v <= 100)) return { error: `${w} must be a whole number from 0 to 100.` };
  if (hi !== null && lo !== null && lo > hi) return { error: 'The lower rate can’t be more than the full rate.' };
  if (op !== null && !(Number.isInteger(op) && op >= 0)) return { error: 'The outside ticket price must be 0 or more.' };
  return { deal: { target: t ?? DEAL_DEFAULTS.target, highPct: hi ?? DEAL_DEFAULTS.highPct, lowPct: lo ?? DEAL_DEFAULTS.lowPct, outsidePricePesewas: op ?? 0 } };
}

// ── Counting (pure: given a night's records) ──
// tickets/orders/entries are plain field objects. members = member passes verified tonight.
export function countEntries({ tickets = [], orders = [], entries = [], members = 0 }) {
  const T = tickets.filter(t => !t.revoked && !t.cancelled && !t.test);
  const O = orders.filter(o => o.status === 'confirmed' && !o.test);
  const used = T.filter(t => t.status === 'used');
  const E = entries.filter(e => !e.undoneAt);
  const byReason = Object.fromEntries(Object.keys(REASONS).map(k => [k, sum(E.filter(e => e.reason === k), e => e.count || 1)]));
  const free = sum(E, e => e.count || 1);
  const online = heads(used.filter(t => t.channel !== 'gate' && !t.comp));
  const gate = heads(used.filter(t => t.channel === 'gate'));
  const comps = heads(used.filter(t => t.comp));
  const tables = O.filter(o => o.kind === 'table');
  return {
    paidOnline: online, paidGate: gate,
    paidSystem: online + gate,
    paidOutside: byReason.outside,
    free: comps + free - byReason.outside,
    comps, byReason,
    tablesArrived: tables.filter(o => o.arrivedAt).length, tablesBooked: tables.length,
    members,
    // Everyone through the door for this night (members and staff are shown apart).
    total: heads(used) + free,
    onlineSold: heads(T.filter(t => t.channel !== 'gate' && !t.comp)),
  };
}

// What the organiser earns (pure). orders: plain field objects; outsideCount: door entries marked
// "outside"; paidPesewas: settlements recorded for this night.
export function computeEarnings({ deal, orders = [], outsideCount = 0, paidPesewas = 0 }) {
  const d = deal || dealOf(null);
  const sold = orders.filter(o => o.status === 'confirmed' && !o.test && o.kind === 'ticket' && Number(o.amountPesewas || 0) > 0);
  const ticketsSold = sum(sold, o => o.quantity || 1);
  const ticketMoney = sum(sold, o => o.amountPesewas);
  const evolveit = sum(sold, o => o.evolveitSharePesewas);
  const proceeds = Math.max(0, ticketMoney - evolveit);
  const hit = ticketsSold >= d.target;
  const ratePct = hit ? d.highPct : d.lowPct;
  const share = Math.round(proceeds * ratePct / 100);
  const outsideMoney = outsideCount * d.outsidePricePesewas;
  const outsideOwed = Math.round(outsideMoney * (100 - d.lowPct) / 100);
  const net = share - outsideOwed;
  return {
    target: d.target, highPct: d.highPct, lowPct: d.lowPct, outsidePricePesewas: d.outsidePricePesewas,
    ticketsSold, ticketsToGo: Math.max(0, d.target - ticketsSold), targetMet: hit, ratePct,
    ticketMoneyPesewas: ticketMoney, evolveitPesewas: evolveit, proceedsPesewas: proceeds,
    sharePesewas: share,
    outsideTickets: outsideCount, outsideMoneyPesewas: outsideMoney, outsideOwedPesewas: outsideOwed,
    outsidePriceMissing: outsideCount > 0 && !d.outsidePricePesewas,
    netPesewas: net, paidPesewas, duePesewas: net - paidPesewas,
  };
}

// ── Reading a night ──
async function nightRecords(env, ev, { withMembers = false } = {}) {
  const [tickets, orders, entries] = await Promise.all(['tickets', 'orders', 'door_entries'].map(c => queryWhere(env, c, [{ field: 'eventId', value: ev.id }])));
  let members = 0;
  if (withMembers) {
    if (ev.fields.date && nightKey(ev.fields.date) === bizDate()) members = (await queryWhere(env, 'member_entries', [{ field: 'night', value: bizDate() }])).filter(e => e.fields.method !== 'reentry').length;
  }
  return { tickets: tickets.map(t => t.fields), orders: orders.map(o => o.fields), entries: entries.map(e => ({ id: e.id, ...e.fields })), members };
}

export async function nightEntries(env, ev, opts) {
  const r = await nightRecords(env, ev, opts);
  return { counts: countEntries(r), records: r };
}

// A night's earnings: live estimate, or the locked figures (with payments to date).
export async function nightEarnings(env, ev, records) {
  const r = records || await nightRecords(env, ev);
  const paid = sum((await queryWhere(env, 'settlements', [{ field: 'eventId', value: ev.id }])).map(s => s.fields), s => s.amountPesewas);
  const lock = ev.fields.earningsLock || null;
  if (lock?.figures) {
    const f = lock.figures;
    return { ...f, paidPesewas: paid, duePesewas: f.netPesewas - paid, locked: true, lockedAt: lock.at, lockedByName: lock.byName || '' };
  }
  const outside = sum(r.entries.filter(e => !e.undoneAt && e.reason === 'outside'), e => e.count || 1);
  return { ...computeEarnings({ deal: dealOf(ev.fields), orders: r.orders, outsideCount: outside, paidPesewas: paid }), locked: false };
}

// ── Door: let someone in with no ticket ──
async function countNight(env, user, eventId) {
  if (!requireRole(user, COUNTERS)) return null;
  return eventId ? getDoc(env, 'events', String(eventId)) : null;
}

// POST /api/door/let-in  { eventId, reason, count?, note?, phone?, localId?, at? }
// localId: set by a phone that counted without signal, so sending it twice counts it once.
export async function letIn(env, user, b) {
  const ev = await countNight(env, user, b?.eventId);
  if (!requireRole(user, COUNTERS)) return FORBIDDEN;
  if (!ev) return { error: 'Choose the night first.', status: 404 };
  const reason = Object.hasOwn(REASONS, b?.reason) ? b.reason : null;
  if (!reason) return { error: 'Pick why they’re coming in without a ticket.' };
  const count = Number(b?.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) return { error: `Count 1 to ${MAX_COUNT} people at a time.` };
  const note = clean(b?.note, 120);
  if (reason === 'other' && !note) return { error: 'Say who they are (a few words).' };
  const ph = normalizePhone(b?.phone);
  const local = /^[0-9a-f]{32}$/.test(String(b?.localId || '')) ? String(b.localId) : null;
  const entryId = local || id();
  if (local && await getDoc(env, 'door_entries', local)) return { entryId, already: true, counted: 0 };
  const atMs = Date.parse(b?.at || '');
  const at = local && Number.isFinite(atMs) && atMs <= Date.now() && atMs > Date.now() - 2 * 864e5 ? new Date(atMs) : now();
  await setDoc(env, 'door_entries', entryId, {
    eventId: ev.id, reason, count, note, phoneHint: ph ? `…${ph.slice(-4)}` : '', at, by: uidOf(user), byName: user.name || '', role: user.role,
    ...(local ? { offline: true, syncedAt: now() } : {}),
  });
  await audit(env, user, 'DOOR_LET_IN', { eventId: ev.id, entryId, reason, count });
  return { entryId, counted: count, reason, label: REASONS[reason] };
}

// POST /api/door/let-in/undo  { entryId }: same rule as a mistaken scan.
export async function undoLetIn(env, user, b) {
  if (!requireRole(user, COUNTERS)) return FORBIDDEN;
  const entryId = String(b?.entryId || '');
  const e = /^[0-9a-zA-Z]{16,40}$/.test(entryId) ? await getDoc(env, 'door_entries', entryId) : null;
  if (!e) return { error: 'Nothing to undo.', status: 404 };
  if (e.fields.undoneAt) return { error: 'Already undone.', status: 400 };
  const boss = requireRole(user, BOSSES);
  if (!boss && e.fields.by !== uidOf(user)) return { error: 'Only the person who counted them (or a manager) can undo it.', status: 403 };
  if (!boss && Date.now() - new Date(e.fields.at).getTime() > UNDO_MINUTES * 60e3) return { error: `Undo is only open for ${UNDO_MINUTES} minutes. Ask a manager.`, status: 403 };
  await setDoc(env, 'door_entries', entryId, { ...e.fields, undoneAt: now(), undoneBy: uidOf(user) });
  await audit(env, user, 'DOOR_LET_IN_UNDONE', { eventId: e.fields.eventId, entryId, count: e.fields.count });
  return { undone: true, count: e.fields.count };
}

// ── Organiser earnings: finance and managers ──
// GET /api/admin/organiser-earnings: every organiser night, newest first, with what's still due.
export async function earningsList(env, user) {
  if (!requireRole(user, EARNINGS_VIEW)) return FORBIDDEN;
  const [events, users] = await Promise.all([listDocs(env, 'events'), listDocs(env, 'users')]);
  const names = Object.fromEntries(users.map(u => [u.id, u.fields.name || u.fields.email || 'Organiser']));
  const nights = [];
  for (const ev of events.filter(e => isOrganiserNight(e.fields)).sort((a, b) => new Date(b.fields.date) - new Date(a.fields.date))) {
    const { counts, records } = await nightEntries(env, ev);
    const earnings = await nightEarnings(env, ev, records);
    nights.push({ eventId: ev.id, eventName: ev.fields.name || '', date: ev.fields.date, organiserId: ev.fields.organiserId || null, organiserName: names[ev.fields.organiserId] || '', entries: counts, earnings });
  }
  const due = sum(nights.filter(n => n.earnings.locked), n => Math.max(0, n.earnings.duePesewas));
  const estimated = sum(nights.filter(n => !n.earnings.locked), n => Math.max(0, n.earnings.duePesewas));
  return { nights, totals: { duePesewas: due, estimatedPesewas: estimated }, canLock: requireRole(user, BOSSES), canPay: requireRole(user, BOSSES) };
}

// POST /api/admin/organiser-earnings/lock  { eventId, unlock? }: keep the night's figures as they are.
export async function lockEarnings(env, user, b) {
  if (!requireRole(user, BOSSES)) return FORBIDDEN;
  const ev = b?.eventId ? await getDoc(env, 'events', String(b.eventId)) : null;
  if (!ev || !isOrganiserNight(ev.fields)) return { error: 'That night has no outside organiser.', status: 404 };
  if (b?.unlock === true) {
    if (!ev.fields.earningsLock) return { error: 'This night isn’t locked.' };
    const { earningsLock, ...rest } = ev.fields;
    await setDoc(env, 'events', ev.id, { ...rest, earningsLock: null, updatedAt: now() });
    await audit(env, user, 'ORGANISER_EARNINGS_UNLOCKED', { eventId: ev.id, was: earningsLock.figures?.netPesewas ?? null });
    return { unlocked: true };
  }
  if (ev.fields.earningsLock?.figures) return { error: 'Already locked. Unlock it first to work it out again.' };
  const live = await nightEarnings(env, { ...ev, fields: { ...ev.fields, earningsLock: null } });
  const { paidPesewas, duePesewas, locked, ...figures } = live;
  await setDoc(env, 'events', ev.id, { ...ev.fields, earningsLock: { figures, at: now(), by: uidOf(user), byName: user.name || '' }, updatedAt: now() });
  await audit(env, user, 'ORGANISER_EARNINGS_LOCKED', { eventId: ev.id, netPesewas: figures.netPesewas, ticketsSold: figures.ticketsSold, ratePct: figures.ratePct });
  return { locked: true, figures };
}

// POST /api/admin/organiser-deal  { eventId, deal }: the night's deal (money terms: managers and up).
export async function setDeal(env, user, b) {
  if (!requireRole(user, BOSSES)) return FORBIDDEN;
  const ev = b?.eventId ? await getDoc(env, 'events', String(b.eventId)) : null;
  if (!ev || !isOrganiserNight(ev.fields)) return { error: 'That night has no outside organiser.', status: 404 };
  if (ev.fields.earningsLock?.figures) return { error: 'This night’s earnings are locked. Unlock them first.' };
  const c = cleanDeal(b?.deal);
  if (!c || c.error) return { error: c?.error || 'Fill in the deal.' };
  await setDoc(env, 'events', ev.id, { ...ev.fields, deal: c.deal, updatedAt: now() });
  await audit(env, user, 'ORGANISER_DEAL_SET', { eventId: ev.id, was: ev.fields.deal || null, deal: c.deal });
  return { deal: c.deal };
}
