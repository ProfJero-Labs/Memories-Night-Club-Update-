// Books (phase 1): what the directors read. Sales by night, by event and for a period (drinks
// included), the week's Friday and Saturday side by side, and the money the club should have.
//
// Expected money (cash, MoMo and bank together) on a date =
//   the opening balance finance entered (fin_settings/main, as on a date)
//   + money received from sales after it (every channel except credit; app and keyed)
//   + credit repaid
//   − expenses that count (approved or within budget) − drinks bought (at cost)
// It is what the records say the club should hold. Until finance reconciles it with the bank, MoMo
// and cash counts (a later phase), it is never shown as verified.
import { getDoc, setDoc, queryRecent } from '../lib/firestore.js';
import { now, clean, nightKey } from '../lib/util.js';
import { requireRole } from '../lib/auth.js';
import { FORBIDDEN, bizDate, isDate, audit, int, who } from './common.js';
import { counts } from './money.js';
import { BOOKS_EDIT, BOOKS_VIEW, monthBudget } from './books.js';
import { salesByNight, creditBook, CHANNELS, CATEGORIES, dayLabel } from './books-sales.js';

const DAY = 864e5;
const sum = (arr, f) => arr.reduce((n, x) => n + Number(f(x) || 0), 0);
const shift = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Expenses and drinks bought, by night, in [from, to].
async function moneyOut(env, from, to) {
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - DAY), inRange = d => d >= from && d <= to;
  const [exp, buys] = await Promise.all([queryRecent(env, 'expenses', 'createdAt', since, 20000), queryRecent(env, 'stock_deliveries', 'recordedAt', since, 20000)]);
  const out = {}, at = d => out[d] ||= { expensesPesewas: 0, drinksBoughtPesewas: 0, byMethod: { cash: 0, momo: 0, bank: 0 } };
  for (const e of exp.map(x => x.fields).filter(e => counts(e) && inRange(e.date))) { at(e.date).expensesPesewas += Number(e.amountPesewas); at(e.date).byMethod[e.paidWith || 'cash'] = (at(e.date).byMethod[e.paidWith || 'cash'] || 0) + Number(e.amountPesewas); }
  for (const d of buys.map(x => x.fields).filter(d => d.status === 'confirmed')) {
    const n = d.businessDate || nightKey(d.recordedAt); if (!inRange(n)) continue;
    at(n).drinksBoughtPesewas += Number(d.totalCostPesewas ?? (d.unitCostPesewas != null ? d.unitCostPesewas * (d.confirmedQty ?? d.qty) : 0));
  }
  const pending = exp.map(x => x.fields).filter(e => !e.removed && e.approval === 'pending' && inRange(e.date));
  return { out, pendingPesewas: sum(pending, e => e.amountPesewas), pending: pending.length };
}

async function settings(env) { return (await getDoc(env, 'fin_settings', 'main'))?.fields || null; }

// The money the club should have on `date` (see the top). null without an opening balance.
async function expectedMoney(env, date) {
  const s = await settings(env);
  if (!s || !isDate(s.openingDate)) return null;
  if (date < s.openingDate) return { date, before: true, openingDate: s.openingDate };
  const from = shift(s.openingDate, 1), to = date;
  const [{ nights }, out] = from <= to ? await Promise.all([salesByNight(env, from, to), moneyOut(env, from, to)]) : [{ nights: [] }, { out: {} }];
  const received = sum(nights, n => n.receivedPesewas), repaid = sum(nights, n => n.repaidPesewas);
  const expenses = sum(Object.values(out.out), x => x.expensesPesewas), bought = sum(Object.values(out.out), x => x.drinksBoughtPesewas);
  return { date, openingDate: s.openingDate, openingPesewas: Number(s.openingPesewas), receivedPesewas: received, repaidPesewas: repaid, expensesPesewas: expenses, drinksBoughtPesewas: bought,
    expectedPesewas: Number(s.openingPesewas) + received + repaid - expenses - bought, verified: false, note: 'Expected from the records. Not yet checked against the bank, MoMo and cash counts.' };
}

function periodOf({ period, from, to } = {}) {
  const today = bizDate();
  if (isDate(from) && isDate(to) && from <= to) return { from, to, key: 'custom', label: from === to ? dayLabel(from) : `${dayLabel(from)} to ${dayLabel(to)}` };
  if (period === 'month') return { from: `${today.slice(0, 7)}-01`, to: today, key: 'month', label: 'This month' };
  if (period === 'last-month') { const d = new Date(Date.parse(`${today.slice(0, 7)}-01T12:00:00Z`) - DAY).toISOString().slice(0, 10); return { from: `${d.slice(0, 7)}-01`, to: d, key: 'last-month', label: 'Last month' }; }
  if (period === 'today') return { from: today, to: today, key: 'today', label: 'Tonight' };
  return { from: shift(today, -6), to: today, key: 'week', label: 'The last 7 nights' };
}
const addTo = (acc, src) => { for (const c of Object.keys(CHANNELS)) for (const k of Object.keys(CATEGORIES)) acc[c][k] += src[c][k]; return acc; };
const blank = () => Object.fromEntries(Object.keys(CHANNELS).map(c => [c, Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, 0]))]));
const totals = grid => ({ byChannel: Object.fromEntries(Object.keys(CHANNELS).map(c => [c, sum(Object.values(grid[c]), x => x)])), byCategory: Object.fromEntries(Object.keys(CATEGORIES).map(k => [k, sum(Object.keys(CHANNELS), c => grid[c][k])])) });

export async function overview(env, user, q = {}) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const p = periodOf(q), asOf = isDate(q.asOf) ? q.asOf : p.to;
  const [{ nights, events }, out, credit, expected, budget] = await Promise.all([salesByNight(env, p.from, p.to), moneyOut(env, p.from, p.to), creditBook(env, user), expectedMoney(env, asOf), monthBudget(env, p.to.slice(0, 7))]);
  const all = blank(), app = blank(), keyed = blank();
  for (const n of nights) { addTo(all, n.total); addTo(app, n.app); for (const c of ['cash', 'momo', 'pos']) for (const k of Object.keys(CATEGORIES)) keyed[c][k] += n.keyed[c][k]; for (const k of Object.keys(CATEGORIES)) keyed.credit[k] += Number(n.credit[k] || 0); }
  const T = totals(all), sales = sum(Object.values(T.byChannel), x => x), appTotal = sum(nights, n => n.appPesewas);
  const expenses = sum(Object.values(out.out), x => x.expensesPesewas), bought = sum(Object.values(out.out), x => x.drinksBoughtPesewas);
  const active = nights.filter(n => n.salesPesewas || out.out[n.date]);
  // By event: the night's sales (drinks and everything keyed that night) plus the event's tickets and
  // tables paid online before the night.
  const byEvent = nights.filter(n => n.event).map(n => ({ date: n.date, label: n.label, eventId: n.event.id, name: n.event.name, drinksPesewas: n.byCategory.drinks, nightPesewas: n.salesPesewas,
    ticketsPesewas: events[n.event.id]?.tickets || 0, tablesPesewas: events[n.event.id]?.tables || 0 }))
    .map(e => ({ ...e, otherNightPesewas: e.nightPesewas - e.drinksPesewas })).reverse();
  return {
    period: p, canEdit: requireRole(user, BOOKS_EDIT), channels: CHANNELS, categories: CATEGORIES,
    sales: { totalPesewas: sales, appPesewas: appTotal, keyedPesewas: sales - appTotal, byChannel: T.byChannel, byCategory: T.byCategory, app: totals(app), keyed: totals(keyed),
      receivedPesewas: sales - T.byChannel.credit, creditGivenPesewas: T.byChannel.credit, repaidPesewas: sum(nights, n => n.repaidPesewas) },
    out: { expensesPesewas: expenses, drinksBoughtPesewas: bought, totalPesewas: expenses + bought, waitingPesewas: out.pendingPesewas, waiting: out.pending },
    net: { pesewas: sales - expenses - bought, note: 'Sales (credit included) minus expenses and drinks bought. A guide, not a profit statement.' },
    nights: active.map(n => ({ date: n.date, label: n.label, weekday: n.weekday, event: n.event?.name || '', salesPesewas: n.salesPesewas, appPesewas: n.appPesewas, keyedPesewas: n.keyedPesewas, byChannel: n.byChannel, byCategory: n.byCategory,
      expensesPesewas: out.out[n.date]?.expensesPesewas || 0, drinksBoughtPesewas: out.out[n.date]?.drinksBoughtPesewas || 0, keyedMissing: !n.keyedAt && [5, 6].includes(n.weekday) })).reverse(),
    byEvent, credit: { owedPesewas: credit.totals.owedPesewas, customers: credit.totals.customers }, expected, budget: budget ? { totalPesewas: budget.totalPesewas, spentPesewas: budget.spentPesewas, leftPesewas: budget.leftPesewas, month: budget.month } : null,
  };
}

// The week (Monday to Sunday) holding `date`: Friday and Saturday side by side, and the whole week.
export async function week(env, user, { date } = {}) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const d = isDate(date) ? date : bizDate(), wd = (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7, mon = shift(d, -wd), sun = shift(mon, 6), fri = shift(mon, 4), sat = shift(mon, 5);
  const [{ nights }, out, expected] = await Promise.all([salesByNight(env, mon, sun), moneyOut(env, mon, sun), expectedMoney(env, sun <= bizDate() ? sun : bizDate())]);
  const col = n => n && { date: n.date, label: n.label, event: n.event?.name || '', salesPesewas: n.salesPesewas, appPesewas: n.appPesewas, keyedPesewas: n.keyedPesewas,
    cashPesewas: n.byChannel.cash, momoPesewas: n.byChannel.momo, posPesewas: n.byChannel.pos, bankPesewas: n.byChannel.bank, appChannelPesewas: n.byChannel.app, creditPesewas: n.byChannel.credit, drinksPesewas: n.byCategory.drinks,
    repaidPesewas: n.repaidPesewas, expensesPesewas: out.out[n.date]?.expensesPesewas || 0, drinksBoughtPesewas: out.out[n.date]?.drinksBoughtPesewas || 0, keyed: !!n.keyedAt };
  const whole = nights.reduce((a, n) => { const c = col(n); for (const k of Object.keys(c)) if (k.endsWith('Pesewas')) a[k] = (a[k] || 0) + c[k]; return a; }, {});
  const others = nights.filter(n => ![fri, sat].includes(n.date) && (n.salesPesewas || out.out[n.date]));
  return { from: mon, to: sun, label: `${dayLabel(mon)} to ${dayLabel(sun)}`, prev: shift(mon, -7), next: shift(mon, 7) <= bizDate() ? shift(mon, 7) : null,
    friday: col(nights.find(n => n.date === fri)), saturday: col(nights.find(n => n.date === sat)), otherNights: others.map(col), week: whole, expected };
}

export async function getSettings(env, user) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  return { canEdit: requireRole(user, BOOKS_EDIT), settings: await settings(env) };
}
export async function saveSettings(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return { error: 'Only the finance officer sets the opening balance.', status: 403 };
  const amount = int(b?.openingPesewas);
  if (!Number.isInteger(amount)) return { error: 'Enter the money the club had (bank, MoMo and cash together).' };
  if (!isDate(b?.openingDate) || b.openingDate > bizDate()) return { error: 'Pick the date that balance is for (today or earlier).' };
  const old = await settings(env);
  await setDoc(env, 'fin_settings', 'main', { openingPesewas: amount, openingDate: b.openingDate, note: clean(b?.note, 200), ...who(user), at: now() });
  await audit(env, user, 'OPENING_BALANCE_SET', { before: old ? { openingPesewas: old.openingPesewas, openingDate: old.openingDate } : null, openingPesewas: amount, openingDate: b.openingDate });
  return { saved: true };
}
