// Books (phase 1): sales by trading day, the credit book, and the drinks stock check.
//
// Sales by trading day (a "night", named by the date it started: Friday and Saturday are always
// separate). Two parts, never mixed, so nothing is counted twice:
//   From the app (read, never typed): drinks paid on tabs, quick sales and QR orders (cash, MoMo,
//     Paystack), tickets and tables (the club's share; cash or MoMo at the gate, Paystack online),
//     and tabs closed as a debt (credit).
//   Keyed in by finance: sales made outside the app, by channel (cash, MoMo, POS) and category.
//     fin_days/{date}  keyed { cash|momo|pos: { drinks|tickets|tables|other: pesewas } }, note, by…, at
//     App / Paystack sales are all in the app already, so there is nothing to key for them.
//   Credit (sold now, paid later) comes from the credit book.
//
// The credit book: fin_credit/{id}  date (the night it was sold), customer, phone, category,
//   amountPesewas, note, repayments [{ id, amountPesewas, date, method, by…, at }], removed (+why)
//   A credit sale is a sale on its night but not money received. Repayments are money received on
//   the day they're paid. Tabs closed as a debt in the app are listed too (read only; they're paid
//   through the bill link, and their payments show here).
//
// The drinks stock check: fin_stockchecks/{id}  from, to, lines [{ productId, name, opening,
//   purchases, waste, closing (all in bottles), costPesewas, pricePesewas (per bottle), perPack
//   (bottles in a crate: the page lets finance count in crates) }], note, by…, at
//   Should have sold = opening + bought − closing − recorded breakages; at the selling price that's
//   what the drinks should have brought in, compared with the drinks sales recorded for those nights.
import { getDoc, setDoc, listDocs, queryRecent } from '../lib/firestore.js';
import { now, id, clean, nightKey, normalizePhone } from '../lib/util.js';
import { requireRole } from '../lib/auth.js';
import { FORBIDDEN, bizDate, isDate, audit, int, who, paidNight } from './common.js';
import { BOOKS_EDIT, BOOKS_VIEW, allCodes } from './books.js';

// bank: bank transfers staff recorded in the app ("paid another way", owner, 9 Dec 2026); never keyed.
export const CHANNELS = { cash: 'Cash', momo: 'MoMo', pos: 'POS (card machine)', bank: 'Bank transfer', app: 'App / Paystack', credit: 'Credit (owed)' };
export const KEYED_CHANNELS = ['cash', 'momo', 'pos'];
export const CATEGORIES = { drinks: 'Drinks', tickets: 'Tickets', tables: 'Tables', other: 'Other' };
const REPAY_METHODS = { cash: 'Cash', momo: 'MoMo', pos: 'POS', bank: 'Bank' };
const DAY = 864e5;
const sum = (arr, f) => arr.reduce((n, x) => n + Number(f(x) || 0), 0);
const notFinance = { error: 'Only the finance officer keys in sales.', status: 403 };
const blank = () => Object.fromEntries(Object.keys(CHANNELS).map(c => [c, Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, 0]))]));
export const dayLabel = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const datesBetween = (from, to) => { const out = []; for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`) && out.length < 400; t += DAY) out.push(new Date(t).toISOString().slice(0, 10)); return out; };

// ── What the app recorded, night by night ──
// Returns Map(date → { sales: blank(), repaid: { cash, momo, app } }) for every night in [from, to],
// plus the tickets and tables per event, and the drinks sold per drink (for the stock check).
export async function appFigures(env, from, to) {
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * DAY), inRange = d => d >= from && d <= to;
  const [tabsRaw, qrRaw, ordersRaw, roundsRaw] = await Promise.all([
    queryRecent(env, 'tabs', 'createdAt', since, 20000), queryRecent(env, 'counter_orders', 'createdAt', since, 20000), queryRecent(env, 'orders', 'createdAt', new Date(Date.parse(`${from}T00:00:00Z`) - 120 * DAY), 20000),
    queryRecent(env, 'rounds', 'createdAt', since, 40000),
  ]);
  const days = new Map(), day = d => days.get(d) || days.set(d, { sales: blank(), repaid: { cash: 0, momo: 0, pos: 0, bank: 0, app: 0 } }).get(d);
  // Staff-recorded MoMo, bank and POS payments are in the app, so finance never keys them again.
  const chan = m => (['cash', 'momo', 'pos', 'bank'].includes(m) ? m : 'app');
  const drinksByProduct = {};
  // Tabs: a payment on the tab's own night is a sale; a payment on a debt after it was owed is a repayment.
  for (const t of tabsRaw.map(x => ({ id: x.id, ...x.fields }))) {
    for (const p of t.payments || []) {
      const repay = t.debt && String(p.at) > String(t.debt.at);
      const d = repay ? (p.businessDate || nightKey(p.at)) : t.businessDate;
      if (!inRange(d)) continue;
      if (repay) day(d).repaid[chan(p.method)] += Number(p.amountPesewas || 0);
      else day(d).sales[chan(p.method)].drinks += Number(p.amountPesewas || 0);
    }
    if (t.status === 'owed' && t.debt && inRange(t.businessDate)) day(t.businessDate).sales.credit.drinks += Number(t.debt.amountPesewas || 0);
  }
  const tabNight = Object.fromEntries(tabsRaw.map(x => [x.id, x.fields.businessDate]));
  for (const r of roundsRaw.map(x => x.fields).filter(r => r.status !== 'cancelled' && inRange(tabNight[r.tabId] || ''))) {
    for (const l of r.lines || []) { const n = Math.max(0, l.qty - (l.returnedQty || 0) - (l.brokenQty || 0) - (l.compQty || 0)); if (n) drinksByProduct[l.productId] = (drinksByProduct[l.productId] || 0) + n; }
  }
  for (const o of qrRaw.map(x => x.fields).filter(o => ['paid', 'delivered'].includes(o.status) && o.paidAt && inRange(paidNight(o)))) {
    day(paidNight(o)).sales.app.drinks += Number(o.totalPesewas || 0);
    for (const l of o.lines || []) drinksByProduct[l.itemId] = (drinksByProduct[l.itemId] || 0) + Number(l.qty || 0);
  }
  // Tickets and tables: the club's share (organiser and platform shares aren't the club's money),
  // on the night they were paid. Gate sales were paid in cash or MoMo at the door.
  const events = {};
  for (const o of ordersRaw.map(x => ({ id: x.id, ...x.fields })).filter(o => o.status === 'confirmed' && ['ticket', 'table'].includes(o.kind) && Number(o.amountPesewas) > 0)) {
    const share = Number(o.shares?.memoriesSharePesewas ?? o.amountPesewas), d = o.businessDate || nightKey(o.createdAt);
    const c = o.channel === 'gate' ? (o.paidWith === 'momo' ? 'momo' : 'cash') : 'app', k = o.kind === 'ticket' ? 'tickets' : 'tables';
    if (inRange(d)) day(d).sales[c][k] += share;
    if (o.eventId) { const e = events[o.eventId] ||= { eventId: o.eventId, name: o.eventName || '', tickets: 0, tables: 0 }; e[k] += share; }
  }
  return { days, events, drinksByProduct };
}

// The nights' events: date → { id, name } (a night's event is the one whose date is that night).
export async function eventsByNight(env, from, to) {
  const out = {};
  for (const e of await listDocs(env, 'events')) {
    if (!e.fields.date) continue;
    const d = nightKey(e.fields.date);
    if (d >= from && d <= to && !out[d]) out[d] = { id: e.id, name: e.fields.name || 'Event' };
  }
  return out;
}

const keyedOf = f => { const k = blank(); for (const c of KEYED_CHANNELS) for (const cat of Object.keys(CATEGORIES)) k[c][cat] = Number(f?.keyed?.[c]?.[cat] || 0); return k; };
// Credit sales and repayments from the credit book, by night.
export async function creditFigures(env, from, to) {
  const rows = (await listDocs(env, 'fin_credit')).map(d => ({ id: d.id, ...d.fields })).filter(c => !c.removed);
  const given = {}, repaid = {};
  for (const c of rows) {
    if (c.date >= from && c.date <= to) { const g = given[c.date] ||= blank().credit; g[c.category] = (g[c.category] || 0) + Number(c.amountPesewas); }
    for (const r of c.repayments || []) if (r.date >= from && r.date <= to) { const x = repaid[r.date] ||= { cash: 0, momo: 0, pos: 0, bank: 0 }; x[r.method] = (x[r.method] || 0) + Number(r.amountPesewas); }
  }
  return { given, repaid, rows };
}

// Every night in [from, to]: app, keyed, credit, totals. Used by the day screen and the reports.
export async function salesByNight(env, from, to) {
  const [app, credit, keyedDocs, evs] = await Promise.all([appFigures(env, from, to), creditFigures(env, from, to), listDocs(env, 'fin_days'), eventsByNight(env, from, to)]);
  const keyed = Object.fromEntries(keyedDocs.filter(d => d.id >= from && d.id <= to).map(d => [d.id, d.fields]));
  return { nights: datesBetween(from, to).map(d => {
    const a = app.days.get(d) || { sales: blank(), repaid: { cash: 0, momo: 0, pos: 0, bank: 0, app: 0 } }, k = keyedOf(keyed[d]), cr = credit.given[d] || {};
    const total = blank();
    for (const c of Object.keys(CHANNELS)) for (const cat of Object.keys(CATEGORIES)) total[c][cat] = a.sales[c][cat] + (k[c]?.[cat] || 0) + (c === 'credit' ? Number(cr[cat] || 0) : 0);
    const chTot = Object.fromEntries(Object.keys(CHANNELS).map(c => [c, sum(Object.values(total[c]), x => x)]));
    const catTot = Object.fromEntries(Object.keys(CATEGORIES).map(cat => [cat, sum(Object.keys(CHANNELS), c => total[c][cat])]));
    const appTot = sum(Object.keys(CHANNELS), c => sum(Object.values(a.sales[c]), x => x)), keyedTot = sum(KEYED_CHANNELS, c => sum(Object.values(k[c]), x => x)) + sum(Object.values(cr), x => x);
    const rp = credit.repaid[d] || {};
    return { date: d, label: dayLabel(d), weekday: new Date(`${d}T12:00:00Z`).getUTCDay(), event: evs[d] || null, app: a.sales, keyed: k, credit: cr, total, byChannel: chTot, byCategory: catTot,
      appPesewas: appTot, keyedPesewas: keyedTot, salesPesewas: appTot + keyedTot, receivedPesewas: appTot + keyedTot - chTot.credit,
      repaid: { cash: a.repaid.cash + Number(rp.cash || 0), momo: a.repaid.momo + Number(rp.momo || 0), pos: a.repaid.pos + Number(rp.pos || 0), bank: a.repaid.bank + Number(rp.bank || 0), app: a.repaid.app },
      repaidPesewas: a.repaid.cash + a.repaid.momo + a.repaid.pos + a.repaid.bank + a.repaid.app + sum(Object.values(rp), x => x),
      note: keyed[d]?.note || '', keyedByName: keyed[d]?.byName || '', keyedAt: keyed[d]?.at || null };
  }), events: app.events, drinksByProduct: app.drinksByProduct };
}

export async function dayScreen(env, user, { date } = {}) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const d = isDate(date) ? date : bizDate();
  const { nights } = await salesByNight(env, d, d);
  const prev = new Date(Date.parse(`${d}T12:00:00Z`) - DAY).toISOString().slice(0, 10), next = new Date(Date.parse(`${d}T12:00:00Z`) + DAY).toISOString().slice(0, 10);
  return { ...nights[0], prev, next: next <= bizDate() ? next : null, canEdit: requireRole(user, BOOKS_EDIT), channels: CHANNELS, keyedChannels: KEYED_CHANNELS, categories: CATEGORIES };
}

export async function saveDay(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  if (!isDate(b?.date)) return { error: 'Pick the night.' };
  if (b.date > bizDate()) return { error: 'That night hasn’t happened yet.' };
  const keyed = {};
  for (const c of KEYED_CHANNELS) {
    keyed[c] = {};
    for (const cat of Object.keys(CATEGORIES)) {
      const v = b?.keyed?.[c]?.[cat];
      const n = v === '' || v == null ? 0 : int(v);
      if (!(n >= 0)) return { error: `${CHANNELS[c]}, ${CATEGORIES[cat]}: enter an amount, or leave it blank.` };
      keyed[c][cat] = n;
    }
  }
  const old = await getDoc(env, 'fin_days', b.date);
  await setDoc(env, 'fin_days', b.date, { date: b.date, keyed, note: clean(b?.note, 300), ...who(user), at: now(), changes: Number(old?.fields?.changes || 0) + 1 });
  await audit(env, user, old ? 'SALES_DAY_CHANGED' : 'SALES_DAY_KEYED', { date: b.date, before: old?.fields?.keyed || null, after: keyed });
  return { saved: true };
}

// ── The credit book ──
const creditView = c => { const paid = sum(c.repayments || [], r => r.amountPesewas); return { id: c.id, date: c.date, customer: c.customer, phone: c.phone || '', category: c.category, categoryLabel: CATEGORIES[c.category] || c.category, note: c.note || '',
  amountPesewas: Number(c.amountPesewas), paidPesewas: paid, owedPesewas: c.removed ? 0 : Math.max(0, Number(c.amountPesewas) - paid), removed: !!c.removed, removedReason: c.removedReason || '', byName: c.byName || '',
  repayments: (c.repayments || []).map(r => ({ amountPesewas: r.amountPesewas, date: r.date, method: REPAY_METHODS[r.method] || r.method, byName: r.byName })) }; };

export async function creditBook(env, user) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const [rows, tabsOwed] = await Promise.all([listDocs(env, 'fin_credit'), queryRecent(env, 'tabs', 'createdAt', new Date(Date.now() - 365 * DAY), 20000)]);
  const book = rows.map(d => creditView({ id: d.id, ...d.fields })).sort((a, b) => b.owedPesewas - a.owedPesewas || b.date.localeCompare(a.date));
  // Debts from the app: tabs closed as owed. Paid through the bill link; read only here.
  const app = tabsOwed.map(x => ({ id: x.id, ...x.fields })).filter(t => t.debt).map(t => {
    const paid = sum((t.payments || []).filter(p => String(p.at) > String(t.debt.at)), p => p.amountPesewas);
    return { tabNumber: t.number, date: t.businessDate, customer: t.debt.name, waiter: t.waiterName || '', amountPesewas: Number(t.debt.amountPesewas), paidPesewas: paid, owedPesewas: Math.max(0, Number(t.debt.amountPesewas) - paid) };
  }).sort((a, b) => b.owedPesewas - a.owedPesewas);
  return { canEdit: requireRole(user, BOOKS_EDIT), categories: CATEGORIES, methods: REPAY_METHODS, book, app,
    totals: { owedPesewas: sum(book, c => c.owedPesewas) + sum(app, c => c.owedPesewas), bookOwedPesewas: sum(book, c => c.owedPesewas), appOwedPesewas: sum(app, c => c.owedPesewas), customers: book.filter(c => c.owedPesewas).length + app.filter(c => c.owedPesewas).length } };
}

export async function addCredit(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const customer = clean(b?.customer, 80), amount = int(b?.amountPesewas), date = isDate(b?.date) ? b.date : bizDate();
  if (!customer) return { error: 'Who owes it? Type the customer’s name.' };
  if (!(amount >= 100)) return { error: 'Enter the amount (at least GHS 1).' };
  if (date > bizDate()) return { error: 'That night hasn’t happened yet.' };
  const phone = b?.phone ? normalizePhone(b.phone) : '';
  if (b?.phone && !phone) return { error: 'That phone number doesn’t look right.' };
  const cid = id();
  await setDoc(env, 'fin_credit', cid, { date, customer, phone: phone || '', category: CATEGORIES[b?.category] ? b.category : 'drinks', amountPesewas: amount, note: clean(b?.note, 200), repayments: [], removed: false, ...who(user), createdAt: now() });
  await audit(env, user, 'CREDIT_SALE_ADDED', { creditId: cid, amountPesewas: amount, date });
  return { id: cid };
}

export async function repayCredit(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const d = await getDoc(env, 'fin_credit', String(b?.id || ''));
  if (!d) return { error: 'Not found.', status: 404 };
  const c = creditView({ id: d.id, ...d.fields });
  if (c.removed) return { error: 'This credit sale was taken off.' };
  if (!c.owedPesewas) return { error: 'This is already paid in full.' };
  const amount = b?.amountPesewas === '' || b?.amountPesewas == null ? c.owedPesewas : int(b.amountPesewas);
  if (!(amount >= 100)) return { error: 'Enter the amount paid (at least GHS 1).' };
  if (amount > c.owedPesewas) return { error: `Only GHS ${(c.owedPesewas / 100).toLocaleString('en-GH')} is owed.` };
  const date = isDate(b?.date) ? b.date : bizDate();
  if (date > bizDate()) return { error: 'That date is in the future.' };
  if (date < c.date) return { error: 'A repayment can’t be before the sale.' };
  const method = REPAY_METHODS[b?.method] ? b.method : 'cash';
  await setDoc(env, 'fin_credit', d.id, { ...d.fields, repayments: [...(d.fields.repayments || []), { id: id(), amountPesewas: amount, date, method, ...who(user), at: now() }] });
  await audit(env, user, 'CREDIT_REPAID', { creditId: d.id, amountPesewas: amount, method, date });
  return { repaid: true, owedPesewas: c.owedPesewas - amount };
}

export async function removeCredit(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const d = await getDoc(env, 'fin_credit', String(b?.id || ''));
  if (!d) return { error: 'Not found.', status: 404 };
  if (d.fields.removed) return { error: 'Already taken off.' };
  if ((d.fields.repayments || []).length) return { error: 'Part of it has been repaid, so it stays on record.' };
  const reason = clean(b?.reason, 200); if (!reason) return { error: 'Say why it’s being taken off.' };
  await setDoc(env, 'fin_credit', d.id, { ...d.fields, removed: true, removedReason: reason, removedByName: user.name || '', removedAt: now() });
  await audit(env, user, 'CREDIT_REMOVED', { creditId: d.id, reason });
  return { removed: true };
}

// ── The drinks stock check ──
const checkFigures = (lines, recordedDrinksPesewas) => {
  const rows = lines.map(l => {
    const opening = Number(l.opening || 0), purchases = Number(l.purchases || 0), waste = Number(l.waste || 0), closing = l.closing === '' || l.closing == null ? null : Number(l.closing);
    const sold = closing == null ? null : opening + purchases - waste - closing;
    return { ...l, opening, purchases, waste, closing, shouldHaveSold: sold, expectedPesewas: sold == null ? null : sold * Number(l.pricePesewas || 0), costOfSoldPesewas: sold == null ? null : sold * Number(l.costPesewas || 0),
      closingValuePesewas: closing == null ? null : closing * Number(l.costPesewas || 0), negative: sold != null && sold < 0 };
  });
  const done = rows.filter(r => r.closing != null), expected = sum(done, r => r.expectedPesewas);
  const gap = expected - recordedDrinksPesewas;
  return { rows, totals: { expectedPesewas: expected, costOfSoldPesewas: sum(done, r => r.costOfSoldPesewas), closingValuePesewas: sum(done, r => r.closingValuePesewas), recordedPesewas: recordedDrinksPesewas,
    gapPesewas: gap, gapPct: expected ? Math.round(1000 * gap / expected) / 10 : 0, counted: done.length, notCounted: rows.length - done.length, flagged: Math.abs(gap) >= Math.max(5000, expected * 0.02) || rows.some(r => r.negative) } };
};
// Drinks sales recorded for those nights: the app's plus finance's keyed drinks and drinks on credit.
async function recordedDrinks(env, from, to) {
  const { nights, drinksByProduct } = await salesByNight(env, from, to);
  return { pesewas: sum(nights, n => n.byCategory.drinks), appPesewas: sum(nights, n => sum(Object.keys(CHANNELS), c => n.app[c].drinks)), drinksByProduct };
}

// A new check (prefilled) or a saved one.
export async function stockCheck(env, user, { id: cid, from, to } = {}) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const saved = (await listDocs(env, 'fin_stockchecks')).map(d => ({ id: d.id, ...d.fields })).sort((a, b) => String(b.to).localeCompare(String(a.to)) || String(b.at).localeCompare(String(a.at)));
  const list = saved.map(s => ({ id: s.id, from: s.from, to: s.to, byName: s.byName, at: s.at }));
  if (cid) {
    const s = saved.find(x => x.id === cid); if (!s) return { error: 'Not found.', status: 404 };
    const rec = await recordedDrinks(env, s.from, s.to);
    return { canEdit: requireRole(user, BOOKS_EDIT), list, check: { id: s.id, from: s.from, to: s.to, note: s.note || '', byName: s.byName, at: s.at, ...checkFigures(s.lines, rec.pesewas), appRecordedPesewas: rec.appPesewas, appSoldByProduct: rec.drinksByProduct } };
  }
  // New: from the day after the last check (or 7 nights back) to tonight; opening = the last closing.
  const last = saved[0], today = bizDate();
  const f = isDate(from) ? from : last ? new Date(Date.parse(`${last.to}T12:00:00Z`) + DAY).toISOString().slice(0, 10) : new Date(Date.parse(`${today}T12:00:00Z`) - 6 * DAY).toISOString().slice(0, 10);
  const t = isDate(to) && to >= f ? to : today < f ? f : today;
  const since = new Date(Date.parse(`${f}T00:00:00Z`) - DAY), inRange = d => d >= f && d <= t;
  const [items, buys, moves, rec, codes] = await Promise.all([listDocs(env, 'menu_items'), queryRecent(env, 'stock_deliveries', 'recordedAt', since, 5000), queryRecent(env, 'stock_moves', 'at', since, 20000), recordedDrinks(env, f, t), allCodes(env)]);
  const pack = Object.fromEntries(codes.filter(c => c.kind === 'stock' && c.productId).map(c => [c.productId, c.perPack]));
  const bought = {}, waste = {};
  for (const d of buys.map(x => x.fields).filter(d => d.status === 'confirmed' && inRange(d.businessDate || nightKey(d.recordedAt)))) bought[d.productId] = (bought[d.productId] || 0) + Number(d.confirmedQty ?? d.qty);
  for (const m of moves.map(x => x.fields).filter(m => m.kind === 'waste' && inRange(m.businessDate || nightKey(m.at)))) waste[m.productId] = (waste[m.productId] || 0) - Number(m.qty);
  const lastClose = Object.fromEntries((last?.lines || []).filter(l => l.closing != null && l.closing !== '').map(l => [l.productId, Number(l.closing)]));
  const lines = items.filter(i => !i.fields.deleted && i.fields.tracked !== false).map(i => ({ productId: i.id, name: i.fields.name, opening: lastClose[i.id] ?? '', purchases: bought[i.id] || 0, waste: waste[i.id] || 0, closing: '',
    costPesewas: Number(i.fields.costPesewas || 0), pricePesewas: Number(i.fields.pricePesewas || 0), perPack: pack[i.id] || 1 })).sort((a, b) => a.name.localeCompare(b.name));
  return { canEdit: requireRole(user, BOOKS_EDIT), list, check: { id: null, from: f, to: t, note: '', openingFrom: last ? last.to : null, ...checkFigures(lines, rec.pesewas), appRecordedPesewas: rec.appPesewas, appSoldByProduct: rec.drinksByProduct } };
}

export async function saveStockCheck(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  if (!isDate(b?.from) || !isDate(b?.to) || b.from > b.to) return { error: 'Pick the first and last night the check covers.' };
  if (b.to > bizDate()) return { error: 'The last night hasn’t happened yet.' };
  const rows = Array.isArray(b?.lines) ? b.lines.slice(0, 500) : [];
  if (!rows.length) return { error: 'No drinks in the check.' };
  const num = (v, what, name) => { if (v === '' || v == null) return ''; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : { error: `${name}: ${what} must be a number (0 or more).` }; };
  const lines = [];
  for (const r of rows) {
    const name = clean(r?.name, 80) || 'Drink', l = { productId: clean(r?.productId, 60), name };
    for (const [k, what] of [['opening', 'opening stock'], ['purchases', 'bought'], ['waste', 'broken / free'], ['closing', 'closing stock']]) { const v = num(r?.[k], what, name); if (v?.error) return v; l[k] = v; }
    for (const [k, what] of [['costPesewas', 'cost'], ['pricePesewas', 'selling price']]) { const n = int(r?.[k] ?? 0); if (!(n >= 0)) return { error: `${name}: enter the ${what}.` }; l[k] = n; }
    l.perPack = Number.isInteger(Number(r?.perPack)) && Number(r.perPack) >= 1 ? Number(r.perPack) : 1;
    lines.push(l);
  }
  if (!lines.some(l => l.closing !== '')) return { error: 'Enter the closing stock of at least one drink.' };
  const cid = b?.id ? String(b.id) : id(), old = b?.id ? await getDoc(env, 'fin_stockchecks', cid) : null;
  if (b?.id && !old) return { error: 'Not found.', status: 404 };
  await setDoc(env, 'fin_stockchecks', cid, { from: b.from, to: b.to, lines, note: clean(b?.note, 300), ...who(user), at: now(), ...(old ? { firstAt: old.fields.firstAt || old.fields.at } : {}) });
  await audit(env, user, old ? 'STOCK_CHECK_CHANGED' : 'STOCK_CHECK_SAVED', { checkId: cid, from: b.from, to: b.to });
  return { id: cid };
}
