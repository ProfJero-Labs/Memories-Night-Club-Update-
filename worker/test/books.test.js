// Books, phase 1 (finance): chart of accounts and budget codes, the month's budget by code (counts as
// approved), moves between lines, expenses checked against the budget, sales by night (app + keyed,
// never twice), the credit book, the drinks stock check, the directors' overview and week.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';
import { bizDate } from '../src/ops/common.js';

let ip = 0;
function setup() {
  const { store, env } = createMockEnv();
  env.PUBLIC_SITE_URL = 'https://memories.test';
  store.seed('bar_stations', 'main', { name: 'Main bar', token: 'a'.repeat(32), open: true });
  store.seed('menu_items', 'beer', { name: 'Club', category: 'Beer', unit: 'bottle', pricePesewas: 2500, costPesewas: 1200, available: true, tracked: true });
  store.seed('menu_items', 'jd', { name: 'Jack Daniels', category: 'Spirits', unit: 'bottle', pricePesewas: 90000, costPesewas: 59500, available: true, tracked: true });
  const people = { b1: ['Ama Bartender', 'barStaff'], m1: ['Akos Manager', 'manager'], f1: ['Esi Finance', 'finance'], f2: ['Kojo Finance', 'finance'], d1: ['Nana Director', 'director'], w1: ['Efua Waiter', 'waitStaff'] };
  for (const [uid, [name, role]] of Object.entries(people)) store.seed('users', uid, { name, role, phone: `02400001${Object.keys(people).indexOf(uid)}0` });
  const as = uid => ({ uid, role: people[uid][1] });
  const call = async (method, path, { body, who } = {}) => {
    const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.91.${Math.floor(++ip / 250)}.${ip % 250}` };
    if (who) headers.Authorization = `Bearer ${await idToken({ role: who.role }, { uid: who.uid })}`;
    const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers: { ...headers, 'X-Fresh': '1' }, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, data: JSON.parse((await r.text()) || '{}') };
  };
  return { store, call, B1: as('b1'), M1: as('m1'), F1: as('f1'), F2: as('f2'), D1: as('d1'), W1: as('w1') };
}
const ok = (r, what) => { assert.ok(r.status === 200, `${what}: ${r.status} ${r.data.error || ''}`); return r.data; };
const month = () => bizDate().slice(0, 7);

async function withBudget(ctx) {
  ok(await ctx.call('POST', '/api/ops/books/starter', { who: ctx.F1 }), 'starter');
  return ok(await ctx.call('POST', '/api/ops/books/budget', { who: ctx.F1, body: { month: month(), source: 'upload', fileName: 'December.xlsx', lines: [
    { code: 'BB-01', name: 'Jack Daniels', qty: 3, unitCostPesewas: 59500 },
    { code: 'EX-01', name: 'Media/Promotion', amountPesewas: 200000 },
    { code: 'EX-09', name: 'Electricity', amountPesewas: 200000 },
  ] } }), 'budget');
}

test('starter chart and codes: loaded once, editable, never reused; only finance changes them, directors read', async () => {
  const ctx = setup();
  assert.equal((await ctx.call('POST', '/api/ops/books/starter', { who: ctx.D1 })).status, 403, 'directors read, finance keeps the books');
  const s = ok(await ctx.call('POST', '/api/ops/books/starter', { who: ctx.F1 }), 'starter');
  assert.deepEqual([s.accounts, s.codes], [40, 44]);
  { const again = ok(await ctx.call('POST', '/api/ops/books/starter', { who: ctx.F1 }), 'again'); assert.deepEqual([again.accounts, again.codes], [0, 0], 'loading twice adds nothing'); }
  const set = ok(await ctx.call('GET', '/api/ops/books/setup', { who: ctx.D1 }), 'director reads');
  assert.equal(set.canEdit, false);
  assert.equal(set.codes.find(c => c.code === 'EX-16').glCode, '5020', 'EX-16 maps to the chart’s own free-drinks account');
  assert.equal(set.codes.find(c => c.code === 'BB-01').productId, 'jd', 'a stock code is linked to the drink with the same name');
  assert.match((await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { isNew: true, code: 'EX-01', name: 'Again' } })).data.error, /never reused/);
  assert.match((await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { isNew: true, code: 'EX-17', name: 'Security', glCode: '6999' } })).data.error, /isn’t in the chart/);
  ok(await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { isNew: true, code: 'ex-17', name: 'Security guards', glCode: '6120', category: 'security' } }), 'new code');
  ok(await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { code: 'EX-15', name: 'Miscellaneous Expenses', glCode: '6120', active: false } }), 'retire');
  const after = ok(await ctx.call('GET', '/api/ops/books/setup', { who: ctx.F1 }), 'finance');
  assert.equal(after.codes.find(c => c.code === 'EX-17').category, 'security');
  assert.equal(after.codes.find(c => c.code === 'EX-15').active, false, 'retired, not deleted');
  assert.equal((await ctx.call('GET', '/api/ops/books/setup', { who: ctx.M1 })).status, 403);
});

test('budget: uploaded = approved for the month; versions kept; moves between lines keep the total and are logged', async () => {
  const ctx = setup();
  const b = await withBudget(ctx);
  assert.deepEqual([b.version, b.totalPesewas], [1, 178500 + 400000]);
  let s = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.D1 }), 'director');
  assert.equal(s.budget.lines.find(l => l.code === 'BB-01').amountPesewas, 178500, 'qty × unit cost');
  assert.match(s.budget.approvedNote, /approved by the directors/);
  assert.match((await ctx.call('POST', '/api/ops/books/budget/move', { who: ctx.F1, body: { month: month(), fromCode: 'EX-01', toCode: 'EX-09', amountPesewas: 50000 } })).data.error, /Say why/);
  assert.match((await ctx.call('POST', '/api/ops/books/budget/move', { who: ctx.F1, body: { month: month(), fromCode: 'EX-01', toCode: 'EX-09', amountPesewas: 900000, reason: 'x' } })).data.error, /only GHS 2,000 left/);
  ok(await ctx.call('POST', '/api/ops/books/budget/move', { who: ctx.F1, body: { month: month(), fromCode: 'EX-01', toCode: 'EX-04', amountPesewas: 50000, reason: 'Extra deliveries' } }), 'move to a line not budgeted yet');
  s = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.F1 }), 'after');
  assert.deepEqual([s.budget.lines.find(l => l.code === 'EX-01').amountPesewas, s.budget.lines.find(l => l.code === 'EX-04').amountPesewas, s.budget.totalPesewas], [150000, 50000, 578500]);
  assert.equal(s.moves.length, 1);
  ok(await ctx.call('POST', '/api/ops/books/budget', { who: ctx.F1, body: { month: month(), lines: [{ code: 'EX-01', amountPesewas: 100 }] } }), 'v2');
  s = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.F1 }), 'v2');
  assert.deepEqual(s.versions.map(v => v.version), [2, 1], 'the old version is kept');
  assert.match((await ctx.call('POST', '/api/ops/books/budget', { who: ctx.F1, body: { month: month(), lines: [{ code: 'EX-01', amountPesewas: 1 }, { code: 'EX-01', amountPesewas: 2 }] } })).data.error, /twice/);
});

test('expenses: a budget code is required; inside the line and the total it counts at once; over it waits for a director (not finance)', async () => {
  const ctx = setup();
  await withBudget(ctx);
  assert.match((await ctx.call('POST', '/api/ops/expenses', { who: ctx.M1, body: { description: 'Flyers', amountPesewas: 50000 } })).data.error, /budget line/);
  assert.match((await ctx.call('POST', '/api/ops/expenses', { who: ctx.M1, body: { budgetCode: 'BB-01', description: 'JD', amountPesewas: 50000 } })).data.error, /drinks line/);
  const inside = ok(await ctx.call('POST', '/api/ops/expenses', { who: ctx.M1, body: { budgetCode: 'EX-01', description: 'Flyers', amountPesewas: 150000, paidWith: 'momo' } }), 'inside');
  assert.equal(inside.needsApproval, false);
  const over = ok(await ctx.call('POST', '/api/ops/expenses', { who: ctx.M1, body: { budgetCode: 'EX-01', description: 'Radio advert', amountPesewas: 60000 } }), 'over');
  assert.equal(over.needsApproval, true);
  assert.match(over.overBudget, /over the EX-01 line/);
  const codes = ok(await ctx.call('GET', '/api/ops/books/codes', { who: ctx.M1 }), 'codes for the manager');
  assert.equal(codes.codes.find(c => c.code === 'EX-01').leftPesewas, 50000);
  const list = ok(await ctx.call('GET', '/api/ops/to-approve', { who: ctx.F2 }), 'finance list');
  const item = list.items.find(i => i.id === over.id);
  assert.equal(item.canDecide, false, 'finance can’t approve an over-budget expense, even under GHS 2,000');
  assert.match(item.whyNot, /Over the budget/);
  ok(await ctx.call('POST', '/api/ops/approve', { who: ctx.D1, body: { kind: 'expense', id: over.id, approve: true } }), 'director approves');
  const s = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.F1 }), 'used');
  const l = s.budget.lines.find(x => x.code === 'EX-01');
  assert.deepEqual([l.spentPesewas, l.over], [210000, true]);
  const m = ok(await ctx.call('GET', '/api/ops/money?period=month', { who: ctx.D1 }), 'money report');
  assert.equal(m.moneyOut.find(r => r.key === 'marketing').amountPesewas, 210000, 'shows under Adverts in Money');
  // Drinks bought count against the drink's stock code.
  ok(await ctx.call('POST', '/api/ops/stock/received', { who: ctx.F1, body: { stationId: 'main', productId: 'jd', qty: 2, totalCostPesewas: 119000 } }), 'JD bought');
  const s2 = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.F1 }), 'drinks');
  assert.equal(s2.budget.lines.find(x => x.code === 'BB-01').spentPesewas, 119000);
});

test('a month without a budget by code keeps the old limit rule', async () => {
  const ctx = setup();
  ok(await ctx.call('POST', '/api/ops/budget', { who: ctx.F1, body: { month: month(), lines: {}, expenseLimitPesewas: 50000 } }), 'limit');
  const e = ok(await ctx.call('POST', '/api/ops/expenses', { who: ctx.M1, body: { category: 'dj', description: 'DJ', amountPesewas: 20000 } }), 'old way');
  assert.equal(e.needsApproval, false);
});

test('sales by night: app sales fill in, finance keys only the rest; credit and repayments; Friday and Saturday apart in the week', async () => {
  const ctx = setup();
  ok(await ctx.call('POST', '/api/ops/stock/received', { who: ctx.F1, body: { stationId: 'main', productId: 'beer', qty: 24, totalCostPesewas: 28800 } }), 'beer');
  ok(await ctx.call('POST', '/api/ops/quick-sale', { who: ctx.B1, body: { fromBar: true, lines: [{ productId: 'beer', qty: 4 }], method: 'cash' } }), 'bar sells 4 for cash');
  const today = bizDate();
  let d = ok(await ctx.call('GET', `/api/ops/books/day?date=${today}`, { who: ctx.F1 }), 'day');
  assert.equal(d.app.cash.drinks, 10000, 'from the app, not typed');
  assert.match((await ctx.call('POST', '/api/ops/books/day', { who: ctx.D1, body: { date: today, keyed: {} } })).data.error, /finance/);
  assert.match((await ctx.call('POST', '/api/ops/books/day', { who: ctx.F1, body: { date: today, keyed: { pos: { drinks: -5 } } } })).data.error, /POS/);
  ok(await ctx.call('POST', '/api/ops/books/day', { who: ctx.F1, body: { date: today, keyed: { pos: { drinks: 50000 }, cash: { tickets: 20000 }, app: { drinks: 99999 } }, note: 'Outside bar' } }), 'keyed');
  ok(await ctx.call('POST', '/api/ops/books/credit', { who: ctx.F1, body: { customer: 'Kwesi Mensah', phone: '0244123456', amountPesewas: 30000, date: today } }), 'credit sale');
  d = ok(await ctx.call('GET', `/api/ops/books/day?date=${today}`, { who: ctx.D1 }), 'day after');
  assert.equal(d.keyed.app.drinks, 0, 'app sales can’t be keyed: they’re in the app already');
  assert.deepEqual([d.byChannel.cash, d.byChannel.pos, d.byChannel.credit, d.salesPesewas, d.receivedPesewas, d.appPesewas], [30000, 50000, 30000, 110000, 80000, 10000]);
  let c = ok(await ctx.call('GET', '/api/ops/books/credit', { who: ctx.F1 }), 'credit');
  const cid = c.book[0].id;
  assert.match((await ctx.call('POST', '/api/ops/books/credit/repay', { who: ctx.F1, body: { id: cid, amountPesewas: 40000 } })).data.error, /Only GHS 300/);
  ok(await ctx.call('POST', '/api/ops/books/credit/repay', { who: ctx.F1, body: { id: cid, amountPesewas: 10000, method: 'momo' } }), 'part paid');
  c = ok(await ctx.call('GET', '/api/ops/books/credit', { who: ctx.D1 }), 'credit after');
  assert.deepEqual([c.book[0].paidPesewas, c.book[0].owedPesewas, c.totals.owedPesewas], [10000, 20000, 20000]);
  assert.match((await ctx.call('POST', '/api/ops/books/credit/remove', { who: ctx.F1, body: { id: cid, reason: 'x' } })).data.error, /repaid/);

  ok(await ctx.call('POST', '/api/ops/books/settings', { who: ctx.F1, body: { openingPesewas: 500000, openingDate: new Date(Date.parse(`${today}T12:00:00Z`) - 864e5).toISOString().slice(0, 10) } }), 'opening balance');
  ok(await ctx.call('POST', '/api/ops/books/starter', { who: ctx.F1 }), 'starter');
  ok(await ctx.call('POST', '/api/ops/books/budget', { who: ctx.F1, body: { month: month(), lines: [{ code: 'EX-09', amountPesewas: 200000 }] } }), 'budget');
  ok(await ctx.call('POST', '/api/ops/expenses', { who: ctx.F1, body: { budgetCode: 'EX-09', description: 'ECG', amountPesewas: 15000, paidWith: 'momo' } }), 'expense');
  const o = ok(await ctx.call('GET', '/api/ops/books/overview?period=today', { who: ctx.D1 }), 'overview');
  assert.deepEqual([o.sales.totalPesewas, o.sales.appPesewas, o.sales.keyedPesewas, o.sales.creditGivenPesewas, o.sales.repaidPesewas], [110000, 10000, 100000, 30000, 10000]);
  assert.deepEqual([o.out.expensesPesewas, o.out.drinksBoughtPesewas], [15000, 28800]);
  // 5,000 opening + 800 received + 100 repaid − 150 expenses − 288 drinks = GHS 5,462
  assert.deepEqual([o.expected.expectedPesewas, o.expected.verified], [546200, false]);
  assert.match(o.expected.note, /Not yet checked/);
  const w = ok(await ctx.call('GET', `/api/ops/books/week?date=${today}`, { who: ctx.D1 }), 'week');
  assert.equal(w.week.salesPesewas, 110000);
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (wd === 5) assert.equal(w.friday.salesPesewas, 110000);
  else if (wd === 6) assert.equal(w.saturday.salesPesewas, 110000);
  else assert.equal(w.otherNights[0].salesPesewas, 110000);
  assert.equal((await ctx.call('GET', '/api/ops/books/overview', { who: ctx.M1 })).status, 403, 'the manager doesn’t see the books');
  assert.equal((await ctx.call('GET', '/api/ops/books/week', { who: ctx.W1 })).status, 403);
});

test('drinks stock check: opening + bought − broken − closing, at the selling price, against the drinks sales recorded', async () => {
  const ctx = setup();
  ok(await ctx.call('POST', '/api/ops/stock/received', { who: ctx.F1, body: { stationId: 'main', productId: 'beer', qty: 24, totalCostPesewas: 28800 } }), 'beer');
  ok(await ctx.call('POST', '/api/ops/quick-sale', { who: ctx.B1, body: { fromBar: true, lines: [{ productId: 'beer', qty: 4 }], method: 'cash' } }), '4 sold in the app');
  const today = bizDate();
  const n = ok(await ctx.call('GET', `/api/ops/books/stock?from=${today}&to=${today}`, { who: ctx.F1 }), 'new check');
  const beer = n.check.rows.find(r => r.productId === 'beer');
  assert.equal(beer.purchases, 24, 'bought fills in from the stock records');
  // Finance counts 12 left: should have sold 12 (GHS 300); the app recorded 4 (GHS 100) → GHS 200 gap.
  const lines = n.check.rows.map(r => ({ ...r, opening: 0, closing: r.productId === 'beer' ? 12 : r.closing }));
  const saved = ok(await ctx.call('POST', '/api/ops/books/stock', { who: ctx.F1, body: { from: today, to: today, lines } }), 'save');
  const s = ok(await ctx.call('GET', `/api/ops/books/stock?id=${saved.id}`, { who: ctx.D1 }), 'director reads');
  assert.deepEqual([s.check.totals.expectedPesewas, s.check.totals.recordedPesewas, s.check.totals.gapPesewas, s.check.totals.flagged], [30000, 10000, 20000, true]);
  assert.equal(s.check.appSoldByProduct.beer, 4);
  // Finance keys the GHS 200 sold outside the app: no gap.
  ok(await ctx.call('POST', '/api/ops/books/day', { who: ctx.F1, body: { date: today, keyed: { cash: { drinks: 20000 } } } }), 'keyed');
  const s2 = ok(await ctx.call('GET', `/api/ops/books/stock?id=${saved.id}`, { who: ctx.F1 }), 'again');
  assert.deepEqual([s2.check.totals.gapPesewas, s2.check.totals.flagged], [0, false]);
  const next = ok(await ctx.call('GET', '/api/ops/books/stock', { who: ctx.F1 }), 'next check');
  assert.equal(next.check.rows.find(r => r.productId === 'beer').opening, 12, 'next opening = last closing');
});

test('small bottles come in crates of 24: the budget keeps crates, codes say so, the stock check keeps each drink’s crate size', async () => {
  const ctx = setup();
  ok(await ctx.call('POST', '/api/ops/books/starter', { who: ctx.F1 }), 'starter');
  const set = ok(await ctx.call('GET', '/api/ops/books/setup', { who: ctx.F1 }), 'setup');
  assert.deepEqual([set.codes.find(c => c.code === 'SB-08').perPack, set.codes.find(c => c.code === 'BB-01').perPack, set.codes.find(c => c.code === 'EX-01').perPack], [24, 1, 1]);
  ok(await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { code: 'SB-08', name: 'Club', kind: 'stock', glCode: '1200', productId: 'beer' } }), 'link Club beer to SB-08');
  assert.match((await ctx.call('POST', '/api/ops/books/code', { who: ctx.F1, body: { code: 'SB-08', name: 'Club', kind: 'stock', perPack: 0 } })).data.error, /Bottles per crate/);
  ok(await ctx.call('POST', '/api/ops/books/budget', { who: ctx.F1, body: { month: month(), lines: [{ code: 'SB-08', name: 'Club', qty: 3, unitCostPesewas: 26000 }] } }), 'budget: 3 crates at GHS 260');
  const b = ok(await ctx.call('GET', `/api/ops/books/budget?month=${month()}`, { who: ctx.F1 }), 'budget');
  const l = b.budget.lines[0];
  assert.deepEqual([l.qty, l.perPack, l.amountPesewas], [3, 24, 78000]);
  const n = ok(await ctx.call('GET', '/api/ops/books/stock', { who: ctx.F1 }), 'check');
  assert.equal(n.check.rows.find(r => r.productId === 'beer').perPack, 24);
});

test('paid another way: bank and POS payments staff record show under their channel from the app, never to be keyed again', async () => {
  const ctx = setup();
  ok(await ctx.call('POST', '/api/ops/stock/received', { who: ctx.F1, body: { stationId: 'main', productId: 'beer', qty: 24, totalCostPesewas: 28800 } }), 'beer');
  const pay = async (method, reference, qty) => {
    const t = ok(await ctx.call('POST', '/api/ops/tabs/open', { who: ctx.W1, body: { table: '5' } }), 'tab');
    const r = ok(await ctx.call('POST', '/api/ops/tabs/round', { who: ctx.W1, body: { tabId: t.id, lines: [{ productId: 'beer', qty }] } }), 'round');
    ctx.store.seed('rounds', r.roundId || r.id, { ...ctx.store.get('rounds', r.roundId || r.id).fields, status: 'handed' });
    return ok(await ctx.call('POST', '/api/ops/tabs/checkout', { who: ctx.W1, body: { tabId: t.id, method: 'paid_other', payMethod: method, reference } }), `${method} checkout`);
  };
  await pay('bank', 'BANK0001', 2);
  await pay('pos', 'SLIP0001', 1);
  const d = ok(await ctx.call('GET', `/api/ops/books/day?date=${bizDate()}`, { who: ctx.F1 }), 'day');
  assert.deepEqual([d.app.bank.drinks, d.app.pos.drinks, d.app.app.drinks, d.appPesewas, d.keyedPesewas], [5000, 2500, 0, 7500, 0], 'from the app, under their own channel');
  assert.equal(d.channels.bank, 'Bank transfer');
  assert.ok(!d.keyedChannels.includes('bank'), 'bank is never keyed by finance');
});
