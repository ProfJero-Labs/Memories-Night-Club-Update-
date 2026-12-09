// Books (phase 1): the chart of accounts, budget codes and the month's budget by code.
// Finance keeps them; the directors read them. The double-entry ledger stays hidden: every entry
// carries its budget code and GL account, so the books can be posted later without re-keying.
//
//   fin_accounts/{code}   code, name, type, normal (Debit|Credit), purpose, active, by…, at
//   fin_codes/{code}      code, name, kind stock|expense, glCode, group, category (the Money
//                         report's heading for it), productId (a drink, for stock codes), active
//   fin_budgets/{month}   lines [{ code, name, kind, glCode, group, qty, unitCostPesewas,
//                         amountPesewas (after moves), uploadedPesewas }], totalPesewas, version,
//                         source upload|manual, fileName, setBy…, setAt
//                         Owner's rule (Dec 2026): a budget finance uploads or types in counts as
//                         approved by the directors for that month.
//   fin_budget_versions/{month}__v{n}   every saved version, never overwritten
//   fin_budget_moves/{id} month, fromCode, toCode, amountPesewas, reason, by…, at
//                         Finance moves money between lines freely; the month's total never changes.
//
// Codes and accounts are never deleted or reused: they are retired (active: false) and old
// entries keep pointing to them.
import { getDoc, setDoc, listDocs, queryRecent } from '../lib/firestore.js';
import { now, id, clean, nightKey } from '../lib/util.js';
import { requireRole } from '../lib/auth.js';
import { FORBIDDEN, bizDate, audit, int, who } from './common.js';
import { EXPENSE_CATEGORIES, EXPENSE_HANDS, counts } from './money.js';
import { STARTER_ACCOUNTS, STARTER_CODES } from './books-starter.js';

export const BOOKS_EDIT = ['finance', 'superAdmin'];
export const BOOKS_VIEW = ['finance', 'superAdmin', 'director'];
const notFinance = { error: 'Only the finance officer changes the books.', status: 403 };
const ACCOUNT_TYPES = ['Asset', 'Contra-Asset', 'Liability', 'Equity', 'Income', 'Contra-Income', 'Cost of Sales', 'Expense', 'Other Income'];
// Where the starter codes show in the existing Money report (its expense headings).
const STARTER_CATEGORY = { 'EX-01': 'marketing', 'EX-02': 'repairs', 'EX-03': 'dj', 'EX-04': 'transport', 'EX-05': 'supplies', 'EX-06': 'supplies', 'EX-07': 'cleaning', 'EX-08': 'cleaning',
  'EX-09': 'power', 'EX-10': 'staff', 'EX-11': 'repairs', 'EX-12': 'supplies', 'EX-13': 'cleaning', 'EX-14': 'supplies', 'EX-15': 'other', 'EX-16': 'other' };
export const isMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
export const monthOr = m => (isMonth(m) ? m : bizDate().slice(0, 7));
export const lastDay = m => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const sum = (arr, f) => arr.reduce((n, x) => n + Number(f(x) || 0), 0);
const normCode = c => clean(c, 20).toUpperCase().replace(/\s+/g, '');
const validCode = c => /^[A-Z0-9][A-Z0-9-]{0,19}$/.test(c);

// ── Chart of accounts and budget codes ──
const accountView = d => ({ code: d.id, name: d.fields.name, type: d.fields.type, normal: d.fields.normal, purpose: d.fields.purpose || '', active: d.fields.active !== false });
// Bottles in one pack the club buys: small bottles come in crates of 24 (owner, Dec 2026), big
// bottles are bought singly. Budget quantities and unit costs for a code are per pack.
export const perPackOf = (code, f = {}) => (Number(f.perPack) >= 1 ? Number(f.perPack) : /^SB-/.test(code) ? 24 : 1);
const codeView = d => ({ perPack: perPackOf(d.id, d.fields), code: d.id, name: d.fields.name, kind: d.fields.kind, glCode: d.fields.glCode || '', group: d.fields.group || '', category: d.fields.category || 'other', productId: d.fields.productId || '', active: d.fields.active !== false });
const byCode = (a, b) => a.code.localeCompare(b.code, 'en', { numeric: true });
export async function allCodes(env) { return (await listDocs(env, 'fin_codes')).map(codeView).sort(byCode); }

export async function setup(env, user) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const [accounts, codes, products] = await Promise.all([listDocs(env, 'fin_accounts'), allCodes(env), listDocs(env, 'menu_items')]);
  return { canEdit: requireRole(user, BOOKS_EDIT), accounts: accounts.map(accountView).sort(byCode), codes, accountTypes: ACCOUNT_TYPES, categories: EXPENSE_CATEGORIES,
    products: products.filter(p => !p.fields.deleted).map(p => ({ id: p.id, name: p.fields.name })).sort((a, b) => a.name.localeCompare(b.name)), starter: { accounts: STARTER_ACCOUNTS.length, codes: STARTER_CODES.length } };
}

// Loads the starting chart and codes: only the ones not there yet (nothing finance changed is overwritten).
export async function loadStarter(env, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const [have, haveCodes, products] = await Promise.all([listDocs(env, 'fin_accounts'), listDocs(env, 'fin_codes'), listDocs(env, 'menu_items')]);
  const seenA = new Set(have.map(d => d.id)), seenC = new Set(haveCodes.map(d => d.id)), at = now();
  const drink = name => products.find(p => !p.fields.deleted && String(p.fields.name).trim().toLowerCase() === String(name).trim().toLowerCase())?.id || '';
  let accounts = 0, codes = 0;
  for (const [code, name, type, normal, purpose] of STARTER_ACCOUNTS) {
    if (seenA.has(code)) continue;
    await setDoc(env, 'fin_accounts', code, { code, name, type, normal, purpose, active: true, ...who(user), at }); accounts++;
  }
  for (const [code, name, kind, glCode, group] of STARTER_CODES) {
    if (seenC.has(code)) continue;
    await setDoc(env, 'fin_codes', code, { code, name, kind, glCode, group, category: kind === 'stock' ? 'drinks' : STARTER_CATEGORY[code] || 'other', productId: kind === 'stock' ? drink(name) : '', perPack: perPackOf(code), active: true, ...who(user), at }); codes++;
  }
  await audit(env, user, 'BOOKS_STARTER_LOADED', { accounts, codes });
  return { accounts, codes };
}

export async function saveAccount(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const code = normCode(b?.code);
  if (!/^\d{3,6}$/.test(code)) return { error: 'An account code is 3 to 6 digits, e.g. 6140.' };
  const name = clean(b?.name, 80); if (!name) return { error: 'Give the account a name.' };
  if (!ACCOUNT_TYPES.includes(b?.type)) return { error: 'Pick the account type.' };
  const old = await getDoc(env, 'fin_accounts', code);
  if (b?.isNew && old) return { error: `Account ${code} already exists (${old.fields.name}). Codes are never reused.` };
  const normal = ['Debit', 'Credit'].includes(b?.normal) ? b.normal : (['Liability', 'Equity', 'Income', 'Other Income', 'Contra-Asset'].includes(b.type) ? 'Credit' : 'Debit');
  await setDoc(env, 'fin_accounts', code, { ...(old?.fields || {}), code, name, type: b.type, normal, purpose: clean(b?.purpose, 200), active: b?.active !== false, ...who(user), at: now() });
  await audit(env, user, old ? 'ACCOUNT_CHANGED' : 'ACCOUNT_ADDED', { code, active: b?.active !== false });
  return { saved: true, code };
}

export async function saveCode(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const code = normCode(b?.code);
  if (!validCode(code)) return { error: 'A budget code is letters, numbers and dashes, e.g. EX-17 or BB-11.' };
  const name = clean(b?.name, 80); if (!name) return { error: 'Say what the line is for.' };
  const kind = b?.kind === 'stock' ? 'stock' : 'expense';
  const old = await getDoc(env, 'fin_codes', code);
  if (b?.isNew && old) return { error: `${code} already exists (${old.fields.name}). Codes are never reused.` };
  const glCode = normCode(b?.glCode);
  if (glCode) { const acc = await getDoc(env, 'fin_accounts', glCode); if (!acc) return { error: `Account ${glCode} isn’t in the chart of accounts. Add it first.` }; if (acc.fields.active === false) return { error: `Account ${glCode} is retired.` }; }
  const category = kind === 'stock' ? 'drinks' : EXPENSE_CATEGORIES[b?.category] ? b.category : 'other';
  const perPack = kind === 'stock' ? (b?.perPack === '' || b?.perPack == null ? perPackOf(code, old?.fields) : int(b.perPack)) : 1;
  if (!(perPack >= 1 && perPack <= 100)) return { error: 'Bottles per crate is a whole number from 1 to 100 (1 if bought singly).' };
  await setDoc(env, 'fin_codes', code, { ...(old?.fields || {}), code, name, kind, glCode, group: clean(b?.group, 40) || (kind === 'stock' ? 'Drinks' : 'Running costs'), category,
    productId: kind === 'stock' ? clean(b?.productId, 60) : '', perPack, active: b?.active !== false, ...who(user), at: now() });
  await audit(env, user, old ? 'BUDGET_CODE_CHANGED' : 'BUDGET_CODE_ADDED', { code, active: b?.active !== false });
  return { saved: true, code };
}

// ── The month's budget by code ──
// What has been spent on each code this month: expenses that count (approved or within budget),
// and drinks bought (confirmed stock deliveries, by the drink's stock code).
async function spentByCode(env, m, codes) {
  const from = `${m}-01`, to = lastDay(m), since = new Date(new Date(`${from}T00:00:00Z`).getTime() - 864e5);
  const [exp, buys] = await Promise.all([queryRecent(env, 'expenses', 'createdAt', since, 5000), queryRecent(env, 'stock_deliveries', 'recordedAt', since, 5000)]);
  const inMonth = d => d >= from && d <= to;
  const spent = {}, add = (k, v) => { spent[k] = (spent[k] || 0) + Number(v || 0); };
  let noCode = 0, noCodeDrinks = 0;
  for (const e of exp.map(x => x.fields).filter(e => counts(e) && inMonth(e.date))) { if (e.budgetCode) add(e.budgetCode, e.amountPesewas); else noCode += Number(e.amountPesewas); }
  const byProduct = Object.fromEntries(codes.filter(c => c.kind === 'stock' && c.productId).map(c => [c.productId, c.code]));
  for (const d of buys.map(x => x.fields).filter(d => d.status === 'confirmed' && inMonth(d.businessDate || nightKey(d.recordedAt)))) {
    const cost = Number(d.totalCostPesewas ?? (d.unitCostPesewas != null ? d.unitCostPesewas * (d.confirmedQty ?? d.qty) : 0));
    if (byProduct[d.productId]) add(byProduct[d.productId], cost); else noCodeDrinks += cost;
  }
  return { spent, noCode, noCodeDrinks };
}

export async function monthBudget(env, m) {
  const [bud, codes] = await Promise.all([getDoc(env, 'fin_budgets', m), allCodes(env)]);
  if (!bud) return null;
  const { spent, noCode, noCodeDrinks } = await spentByCode(env, m, codes);
  const lines = (bud.fields.lines || []).map(l => ({ ...l, perPack: l.kind === 'stock' ? Number(l.perPack) || perPackOf(l.code) : 1 })).map(l => ({ ...l, spentPesewas: spent[l.code] || 0, leftPesewas: l.amountPesewas - (spent[l.code] || 0) }))
    .map(l => ({ ...l, over: l.leftPesewas < 0, usedPct: l.amountPesewas ? Math.round(100 * l.spentPesewas / l.amountPesewas) : (l.spentPesewas ? 100 : 0) }));
  // Spent on codes that aren't in this month's budget (they still count against the month's total).
  const inBudget = new Set(lines.map(l => l.code));
  const outside = Object.entries(spent).filter(([k, v]) => !inBudget.has(k) && v).map(([code, v]) => ({ code, name: codes.find(c => c.code === code)?.name || code, spentPesewas: v }));
  const total = Number(bud.fields.totalPesewas), spentAll = sum(lines, l => l.spentPesewas) + sum(outside, x => x.spentPesewas) + noCode + noCodeDrinks;
  return { month: m, version: bud.fields.version, source: bud.fields.source, fileName: bud.fields.fileName || '', setByName: bud.fields.setByName || '', setAt: bud.fields.setAt, approvedNote: 'Counts as approved by the directors for the month (owner’s rule).',
    lines, outside, noCodePesewas: noCode, noCodeDrinksPesewas: noCodeDrinks, totalPesewas: total, spentPesewas: spentAll, leftPesewas: total - spentAll };
}

export async function budgetScreen(env, user, { month } = {}) {
  if (!requireRole(user, BOOKS_VIEW)) return FORBIDDEN;
  const m = monthOr(month);
  const [b, moves, versions, codes] = await Promise.all([monthBudget(env, m), listDocs(env, 'fin_budget_moves'), listDocs(env, 'fin_budget_versions'), allCodes(env)]);
  return { month: m, label: new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }), canEdit: requireRole(user, BOOKS_EDIT), budget: b, codes,
    moves: moves.map(d => d.fields).filter(x => x.month === m).sort((a, b) => String(b.at).localeCompare(String(a.at))),
    versions: versions.map(d => d.fields).filter(x => x.month === m).map(v => ({ version: v.version, totalPesewas: v.totalPesewas, source: v.source, fileName: v.fileName || '', setByName: v.setByName, setAt: v.setAt })).sort((a, b) => b.version - a.version) };
}

// Saves the month's budget (from an uploaded file, already read into lines by the page, or typed
// in). A new version each time; the old ones are kept. Unknown codes are added as new codes.
export async function saveBudget(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const m = monthOr(b?.month), rows = Array.isArray(b?.lines) ? b.lines.slice(0, 400) : [];
  if (!rows.length) return { error: 'The budget has no lines.' };
  const codes = Object.fromEntries((await allCodes(env)).map(c => [c.code, c]));
  const lines = [], seen = new Set(), problems = [];
  for (const [i, r] of rows.entries()) {
    const code = normCode(r?.code), name = clean(r?.name, 80) || codes[code]?.name || '';
    if (!validCode(code)) { problems.push(`Line ${i + 1}: “${clean(r?.code, 20)}” isn’t a budget code.`); continue; }
    if (seen.has(code)) { problems.push(`${code} is in the budget twice.`); continue; }
    seen.add(code);
    const qty = r?.qty === '' || r?.qty == null ? null : Number(r.qty), unit = r?.unitCostPesewas === '' || r?.unitCostPesewas == null ? null : int(r.unitCostPesewas);
    let amount = r?.amountPesewas === '' || r?.amountPesewas == null ? null : int(r.amountPesewas);
    if (amount == null && qty != null && unit != null) amount = Math.round(qty * unit);
    if (!(amount >= 0)) { problems.push(`${code}: no amount.`); continue; }
    if (codes[code]?.active === false) { problems.push(`${code} is retired: use a new code.`); continue; }
    const kind = codes[code]?.kind || (r?.kind === 'stock' || /^(BB|SB)-/.test(code) ? 'stock' : 'expense');
    lines.push({ perPack: kind === 'stock' ? (codes[code]?.perPack || perPackOf(code)) : 1, code, name: name || code, kind, glCode: codes[code]?.glCode || normCode(r?.glCode), group: codes[code]?.group || clean(r?.group, 40) || (kind === 'stock' ? 'Drinks' : 'Running costs'),
      qty: Number.isFinite(qty) ? qty : null, unitCostPesewas: Number.isInteger(unit) ? unit : null, amountPesewas: amount, uploadedPesewas: amount });
  }
  if (problems.length) return { error: problems.slice(0, 6).join(' '), problems };
  const at = now();
  for (const l of lines.filter(l => !codes[l.code])) {
    await setDoc(env, 'fin_codes', l.code, { code: l.code, name: l.name, kind: l.kind, glCode: l.glCode, group: l.group, category: l.kind === 'stock' ? 'drinks' : STARTER_CATEGORY[l.code] || 'other', productId: '', perPack: l.perPack, active: true, ...who(user), at });
  }
  const old = await getDoc(env, 'fin_budgets', m), version = Number(old?.fields?.version || 0) + 1;
  const doc = { month: m, lines, totalPesewas: sum(lines, l => l.amountPesewas), version, source: b?.source === 'upload' ? 'upload' : 'manual', fileName: clean(b?.fileName, 120), setBy: who(user).by, setByName: who(user).byName, setAt: at };
  await setDoc(env, 'fin_budget_versions', `${m}__v${version}`, doc);
  await setDoc(env, 'fin_budgets', m, doc);
  await audit(env, user, 'BOOKS_BUDGET_SAVED', { month: m, version, totalPesewas: doc.totalPesewas, lines: lines.length, newCodes: lines.filter(l => !codes[l.code]).map(l => l.code) });
  return { saved: true, version, totalPesewas: doc.totalPesewas, lines: lines.length };
}

// Moves money from one line to another. The month's total stays the same; a line can't give more
// than it has left unspent.
export async function moveBudget(env, b, user) {
  if (!requireRole(user, BOOKS_EDIT)) return notFinance;
  const m = monthOr(b?.month), amount = int(b?.amountPesewas), from = normCode(b?.fromCode), to = normCode(b?.toCode), reason = clean(b?.reason, 200);
  if (!(amount >= 100)) return { error: 'Enter the amount to move (at least GHS 1).' };
  if (!from || !to || from === to) return { error: 'Pick the line to take from and a different line to give to.' };
  if (!reason) return { error: 'Say why the money is moving.' };
  const cur = await monthBudget(env, m);
  if (!cur) return { error: 'There’s no budget for this month yet.' };
  const src = cur.lines.find(l => l.code === from);
  if (!src) return { error: `${from} isn’t in this month’s budget.` };
  if (src.leftPesewas < amount) return { error: `${from} has only GHS ${(Math.max(0, src.leftPesewas) / 100).toLocaleString('en-GH')} left unspent.` };
  const bud = await getDoc(env, 'fin_budgets', m), lines = bud.fields.lines.map(l => ({ ...l }));
  let dst = lines.find(l => l.code === to);
  if (!dst) {
    const c = await getDoc(env, 'fin_codes', to);
    if (!c || c.fields.active === false) return { error: `${to} isn’t an active budget code. Add it under Set up first.` };
    dst = { code: to, name: c.fields.name, kind: c.fields.kind, glCode: c.fields.glCode || '', group: c.fields.group || '', qty: null, unitCostPesewas: null, amountPesewas: 0, uploadedPesewas: 0 };
    lines.push(dst);
  }
  lines.find(l => l.code === from).amountPesewas -= amount; dst.amountPesewas += amount;
  await setDoc(env, 'fin_budgets', m, { ...bud.fields, lines });
  await setDoc(env, 'fin_budget_moves', id(), { month: m, fromCode: from, toCode: to, amountPesewas: amount, reason, ...who(user), at: now() });
  await audit(env, user, 'BOOKS_BUDGET_MOVED', { month: m, from, to, amountPesewas: amount, reason });
  return { moved: true };
}

// ── Expenses against the budget (called by money.addExpense) ──
// Owner's rule (Dec 2026): inside its line and the month's total, an expense needs no director;
// over either, it waits for a director. Returns { error } | { code, glCode, category, over, why }.
export async function checkExpense(env, { budgetCode, amount, date }) {
  const m = date.slice(0, 7), b = await monthBudget(env, m);
  if (!b) return budgetCode ? { error: `There’s no budget for ${m} yet, so the code can’t be checked. Finance uploads the budget first.` } : null;
  const code = normCode(budgetCode);
  if (!code) return { error: 'Pick the budget line it comes from.' };
  const c = await getDoc(env, 'fin_codes', code);
  if (!c) return { error: `${code} isn’t a budget code.` };
  if (c.fields.active === false) return { error: `${code} is retired. Pick another line.` };
  if (c.fields.kind === 'stock') return { error: `${code} is a drinks line: record drinks under Stock → drinks bought, not as an expense.` };
  const line = b.lines.find(l => l.code === code);
  const why = !line ? `${code} has no money in this month’s budget` : amount > line.leftPesewas ? `over the ${code} line (GHS ${(Math.max(0, line.leftPesewas) / 100).toLocaleString('en-GH')} left)`
    : amount > b.leftPesewas ? `over the month’s total budget (GHS ${(Math.max(0, b.leftPesewas) / 100).toLocaleString('en-GH')} left)` : '';
  return { code, glCode: c.fields.glCode || '', category: EXPENSE_CATEGORIES[c.fields.category] ? c.fields.category : 'other', name: c.fields.name, over: !!why, why };
}

// The codes someone recording an expense can pick, with what's left this month.
export async function expenseCodes(env, user, { month } = {}) {
  if (!requireRole(user, EXPENSE_HANDS)) return FORBIDDEN;
  const m = monthOr(month), [b, codes] = await Promise.all([monthBudget(env, m), allCodes(env)]);
  const left = Object.fromEntries((b?.lines || []).map(l => [l.code, l.leftPesewas]));
  return { month: m, hasBudget: !!b, monthLeftPesewas: b?.leftPesewas ?? null,
    codes: codes.filter(c => c.active && c.kind === 'expense').map(c => ({ code: c.code, name: c.name, leftPesewas: left[c.code] ?? null, inBudget: c.code in left })) };
}
