// Books (finance, phase 1). Finance keys and keeps them; the directors read them.
//   booksHome: the list · overviewView: sales by night, event and period, money out, expected money
//   weekView: Friday and Saturday side by side · dayView: one night's sales (app + keyed)
//   creditView: who owes what, repayments · budgetBooksView: the month's budget by code (upload,
//   type in, move between lines) · stockCheckView: opening/closing drinks stock against sales
//   setupView: chart of accounts, budget codes, opening balance
import { $, $$, esc } from '../app.js';
import { sapi } from '../staff.js';
import { sheet, say, st, busy, ghsIn, moneyField, money } from './ops-ui.js';
import { labelTables } from './ops-views.js';
import { readSheets, budgetLines } from './xlsx-read.js';

const signed = n => `${n < 0 ? '−' : ''}${money(Math.abs(n))}`;
const row = (label, value, sub = '', cls = '') => `<div class="ln ${cls}"><span>${label}${sub ? `<br><small class="muted">${sub}</small>` : ''}</span><span style="white-space:nowrap">${value}</span></div>`;
const go = to => { location.hash = to; };
const cedis = p => (p == null || p === '' ? '' : String(Number(p) / 100));
const today = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10);
// Small bottles are bought in crates (24 by default): budget quantity and unit cost are per crate.
const packNote = l => (l.kind === 'stock' && l.qty != null ? (l.perPack > 1 ? `<br>${l.qty} crate${l.qty === 1 ? '' : 's'} of ${l.perPack} = ${l.qty * l.perPack} bottles${l.unitCostPesewas != null ? ` · ${money(l.unitCostPesewas)} a crate, ${money(Math.round(l.unitCostPesewas / l.perPack))} a bottle` : ''}` : `<br>${l.qty} bottle${l.qty === 1 ? '' : 's'}${l.unitCostPesewas != null ? ` at ${money(l.unitCostPesewas)}` : ''}`) : '');
// A count typed in crates and bottles: "3c" = 3 crates, "3c 5" = 3 crates + 5 bottles, "77" = 77 bottles.
export const bottlesOf = (v, perPack = 1) => { const t = String(v ?? '').trim().toLowerCase(); if (t === '') return ''; const m = t.match(/^(\d+(?:\.\d+)?)\s*c(?:rates?)?\s*\+?\s*(\d+(?:\.\d+)?)?$/); return m ? Number(m[1]) * perPack + Number(m[2] || 0) : t; };
const NOT_VERIFIED = '<span class="st waiting" style="white-space:normal">Not checked against the bank yet</span>';

export function booksHome(el, { canEdit = false } = {}) {
  const b = (to, t, s) => `<button type="button" class="row-btn" data-to="${to}"><span class="t">${t}</span><span class="s">${s}</span><span class="r"></span></button>`;
  el.innerHTML = `<h1>Books</h1><p class="lead" style="margin:0">Sales from the app fill in by themselves. ${canEdit ? 'You add what happened outside the app.' : 'Finance adds what happened outside the app.'}</p>
    <div class="rows">
      ${b('bk-overview', 'Overview', 'Sales by night, event and period · money out · expected money')}
      ${b('bk-week', 'This week: Friday and Saturday', 'Sales, MoMo, POS, app, credit, expenses')}
      ${b(`bk-day/${today()}`, canEdit ? 'Key in a night’s sales' : 'A night’s sales', 'Cash, MoMo and POS sales made outside the app')}
      ${b('bk-credit', 'Credit book', 'Who owes the club, repayments')}
      ${b('bk-budget', 'Budget by code', 'Upload or type in the month’s budget · what’s left on each line')}
      ${b('bk-stock', 'Drinks stock check', 'Opening and closing stock against drinks sold')}
      ${b('bk-setup', 'Set up', 'Chart of accounts · budget codes · opening balance')}
    </div>`;
  $$('[data-to]', el).forEach(x => x.onclick = () => go(x.dataset.to));
}

// ── Overview ──
export async function overviewView(el, period = 'week') {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const o = await sapi(`/api/ops/books/overview?period=${encodeURIComponent(period)}`);
  const s = o.sales, ch = o.channels, cat = o.categories, x = o.expected;
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">Overview</h1>
    <div class="seg" role="radiogroup" aria-label="Period" style="grid-template-columns:repeat(4,minmax(0,1fr))">${[['today', 'Tonight'], ['week', '7 nights'], ['month', 'This month'], ['last-month', 'Last month']].map(([k, l]) => `<button type="button" class="mid ${k === o.period.key ? 'on' : ''}" data-per="${k}" role="radio" aria-checked="${k === o.period.key}">${l}</button>`).join('')}</div>
    <div class="hero-stack"><div class="hero ${s.totalPesewas ? 'good' : ''}"><span>Sales · ${esc(o.period.label)}</span><b>${money(s.totalPesewas)}</b><span>${money(s.appPesewas)} from the app · ${money(s.keyedPesewas)} keyed in by finance</span></div>
      <div class="hero-row"><div class="hero pos-money"><span>Money out</span><b>${money(o.out.totalPesewas)}</b></div><div class="hero pos-money"><span>Credit still owed</span><b>${money(o.credit.owedPesewas)}</b></div></div></div>
    ${x ? (x.before ? `<div class="say warn">The opening balance is for ${esc(x.openingDate)}: pick a later period to see expected money.</div>` : `<div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Expected money, ${esc(x.date)}</span><b>${signed(x.expectedPesewas)}</b></div><p class="how">Bank, MoMo and cash together. ${NOT_VERIFIED}</p>
      <details class="fold"><summary>How it’s worked out</summary><div class="lines-list">${row(`Opening balance (${esc(x.openingDate)})`, money(x.openingPesewas))}${row('+ Money received from sales', money(x.receivedPesewas))}${row('+ Credit repaid', money(x.repaidPesewas))}${row('− Expenses', money(x.expensesPesewas))}${row('− Drinks bought', money(x.drinksBoughtPesewas))}<div class="ln total"><span>Expected</span><span>${signed(x.expectedPesewas)}</span></div></div><p class="muted" style="margin:0">${esc(x.note)}</p></details></div>`)
      : `<div class="say warn"><b>No opening balance yet</b>${o.canEdit ? 'Enter it under Set up to see the money the club should have.' : 'Finance enters it under Books → Set up.'}</div>`}
    ${o.out.waiting ? `<div class="say warn"><b>${o.out.waiting} expense${o.out.waiting > 1 ? 's' : ''} waiting for a director: ${money(o.out.waitingPesewas)}</b>Over the budget. Not counted until approved.</div>` : ''}
    <details class="fold" open><summary>Sales by how they were paid</summary><div class="lines-list">${Object.keys(ch).map(k => row(esc(ch[k]), `<b>${money(s.byChannel[k])}</b>`, `app ${money(s.app.byChannel[k])} · keyed in ${money(s.keyed.byChannel[k])}`)).join('')}<div class="ln total"><span>Total</span><span>${money(s.totalPesewas)}</span></div></div>
      <div class="lines-list">${row('Received (everything but credit)', money(s.receivedPesewas))}${row('Sold on credit', money(s.creditGivenPesewas))}${row('Credit repaid in this period', money(s.repaidPesewas))}</div></details>
    <details class="fold"><summary>Sales by what was sold</summary><div class="lines-list">${Object.keys(cat).map(k => row(esc(cat[k]), money(s.byCategory[k]), `app ${money(s.app.byCategory[k])} · keyed ${money(s.keyed.byCategory[k])}`)).join('')}</div></details>
    <details class="fold"><summary>Money out</summary><div class="lines-list">${row('Expenses', money(o.out.expensesPesewas))}${row('Drinks bought (at cost)', money(o.out.drinksBoughtPesewas))}<div class="ln total"><span>Total</span><span>${money(o.out.totalPesewas)}</span></div></div>
      ${row('Sales minus money out', signed(o.net.pesewas))}<p class="muted" style="margin:0">${esc(o.net.note)}</p>
      ${o.budget ? `<p class="muted" style="margin:0">Budget for ${esc(o.budget.month)}: ${money(o.budget.spentPesewas)} used of ${money(o.budget.totalPesewas)} (${money(o.budget.leftPesewas)} left).</p>` : ''}</details>
    <details class="fold" open><summary>Night by night</summary>${o.nights.length ? `<div class="lines-list">${o.nights.map(n => `<div class="ln tap" data-day="${n.date}"><span><b>${esc(n.label)}</b>${n.event ? ` · ${esc(n.event)}` : ''}<br><small class="muted">app ${money(n.appPesewas)} · keyed ${money(n.keyedPesewas)} · drinks ${money(n.byCategory.drinks)}${n.expensesPesewas ? ` · expenses ${money(n.expensesPesewas)}` : ''}</small>${n.keyedMissing ? `<br>${st('waiting', 'Finance hasn’t keyed this night yet')}` : ''}</span><span>${money(n.salesPesewas)}</span></div>`).join('')}</div>` : '<p class="muted" style="margin:0">No sales in this period.</p>'}</details>
    ${o.byEvent.length ? `<details class="fold"><summary>By event</summary><div class="lines-list">${o.byEvent.map(e => row(`<b>${esc(e.name)}</b> <small class="muted">${esc(e.label)}</small>`, money(e.nightPesewas + e.ticketsPesewas + e.tablesPesewas), `drinks ${money(e.drinksPesewas)} · other sales that night ${money(e.otherNightPesewas)} · tickets and tables paid online ${money(e.ticketsPesewas + e.tablesPesewas)}`)).join('')}</div>
      <p class="muted" style="margin:0">Tickets and tables are the club’s share. Ones bought online before the night are counted on the night they were paid, and also shown here against their event.</p></details>` : ''}</div>`;
  $$('[data-per]', el).forEach(b => b.onclick = () => overviewView(el, b.dataset.per));
  $$('[data-day]', el).forEach(b => b.onclick = () => go(`bk-day/${b.dataset.day}`));
  labelTables(el);
}

// ── The week: Friday and Saturday side by side ──
export async function weekView(el, date) {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const w = await sapi(`/api/ops/books/week${date ? `?date=${date}` : ''}`);
  const cols = [['Friday', w.friday], ['Saturday', w.saturday], ['Whole week', w.week]];
  const lines = [['Sales', 'salesPesewas'], ['From the app', 'appPesewas'], ['Keyed in by finance', 'keyedPesewas'], ['Cash', 'cashPesewas'], ['MoMo', 'momoPesewas'], ['POS', 'posPesewas'], ['Bank transfer', 'bankPesewas'], ['App / Paystack', 'appChannelPesewas'], ['Credit (owed)', 'creditPesewas'], ['Drinks', 'drinksPesewas'], ['Credit repaid', 'repaidPesewas'], ['Expenses', 'expensesPesewas'], ['Drinks bought', 'drinksBoughtPesewas']];
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">The week</h1>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><button class="sbtn" data-wk="${w.prev}">← Week before</button><b>${esc(w.label)}</b>${w.next ? `<button class="sbtn" data-wk="${w.next}">Next →</button>` : '<span></span>'}</div>
    <div class="wk-grid" role="table" aria-label="The week" style="display:grid;grid-template-columns:minmax(0,1.3fr) repeat(3,minmax(0,1fr));gap:0;font-size:14px;border:1px solid var(--line-2)">
      <div role="row" style="display:contents"><span role="columnheader" style="padding:8px 6px;background:var(--ink-2)"></span>${cols.map(([l, c]) => `<span role="columnheader" style="padding:8px 6px;background:var(--ink-2);text-align:right;font-weight:700">${l}${c?.label && l !== 'Whole week' ? `<br><small class="muted" style="font-weight:400">${esc(c.label.replace(/^\w+ /, ''))}</small>` : ''}</span>`).join('')}</div>
      ${lines.map(([l, k], i) => `<div role="row" style="display:contents"><span role="rowheader" style="padding:8px 6px;border-top:1px solid var(--line);${i === 0 ? 'font-weight:700' : ''}">${l}</span>${cols.map(([, c]) => `<span role="cell" style="padding:8px 6px;border-top:1px solid var(--line);text-align:right;white-space:nowrap;${i === 0 ? 'font-weight:700' : ''}">${c ? money(c[k] || 0).replace('GHS ', '') : '—'}</span>`).join('')}</div>`).join('')}
    </div><p class="muted" style="margin:0">Amounts in GHS.</p>
    ${[w.friday, w.saturday].filter(c => c && !c.keyed).length ? `<div class="say warn">${[['Friday', w.friday], ['Saturday', w.saturday]].filter(([, c]) => c && !c.keyed).map(([d]) => d).join(' and ')}: finance hasn’t keyed in sales made outside the app yet.</div>` : ''}
    ${w.otherNights.length ? `<details class="fold"><summary>Other nights this week</summary><div class="lines-list">${w.otherNights.map(n => `<div class="ln tap" data-day="${n.date}"><span>${esc(n.label)}</span><span>${money(n.salesPesewas)}</span></div>`).join('')}</div></details>` : ''}
    ${[w.friday, w.saturday].filter(Boolean).map(c => `<button class="big ghost" data-day="${c.date}">${esc(c.label)}: open the night</button>`).join('')}
    ${w.expected && !w.expected.before ? `<div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Expected money, ${esc(w.expected.date)}</span><b>${signed(w.expected.expectedPesewas)}</b></div><p class="how">${NOT_VERIFIED}</p></div>` : ''}</div>`;
  $$('[data-wk]', el).forEach(b => b.onclick = () => go(`bk-week/${b.dataset.wk}`));
  $$('[data-day]', el).forEach(b => b.onclick = () => go(`bk-day/${b.dataset.day}`));
  labelTables(el);
}

// ── One night's sales ──
export async function dayView(el, date) {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const d = await sapi(`/api/ops/books/day${date ? `?date=${date}` : ''}`);
  const cats = Object.entries(d.categories), ch = d.channels;
  const appRows = Object.keys(ch).filter(c => d.app[c] && Object.values(d.app[c]).some(Boolean));
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">${esc(d.label)}</h1>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><button class="sbtn" data-dd="${d.prev}">← Night before</button><input type="date" id="ddPick" value="${esc(d.date)}" max="${esc(today())}" style="min-height:44px" aria-label="Pick a night">${d.next ? `<button class="sbtn" data-dd="${d.next}">Next →</button>` : '<span></span>'}</div>
    ${d.event ? `<p class="muted" style="margin:0">Event: <b>${esc(d.event.name)}</b></p>` : ''}
    <div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Sales this night</span><b>${money(d.salesPesewas)}</b></div><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Received (not credit)</span><b>${money(d.receivedPesewas)}</b></div></div>
    <h2 style="margin:0">From the app <small class="muted">(fills in by itself)</small></h2>
    ${appRows.length ? `<div class="lines-list">${appRows.map(c => row(esc(ch[c]), money(Object.values(d.app[c]).reduce((a, b) => a + b, 0)), cats.filter(([k]) => d.app[c][k]).map(([k, l]) => `${esc(l)} ${money(d.app[c][k])}`).join(' · '))).join('')}<div class="ln total"><span>Total from the app</span><span>${money(d.appPesewas)}</span></div></div>` : '<p class="muted" style="margin:0">Nothing was sold through the app this night.</p>'}
    <h2 style="margin:0">Sold outside the app <small class="muted">(keyed in by finance)</small></h2>
    <p class="muted" style="margin:0">Only what the app didn’t record. Paystack and QR sales are always in the app already, so there’s nothing to key for them.</p>
    ${d.keyedChannels.map(c => `<fieldset class="fold" style="border:1px solid var(--line-2);padding:10px 12px;margin:0"><legend><b>${esc(ch[c])}</b></legend><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:0 12px">
      ${cats.map(([k, l]) => d.canEdit ? moneyField(`k_${c}_${k}`, l, d.keyed[c][k] ? cedis(d.keyed[c][k]) : '') : row(esc(l), money(d.keyed[c][k]))).join('')}</div></fieldset>`).join('')}
    ${d.canEdit ? `<div class="sfield"><label for="kNote">Note (optional)</label><input id="kNote" maxlength="300" value="${esc(d.note)}" placeholder="e.g. POS figures from the machine’s end-of-day slip"></div><div id="kMsg"></div><button class="big" id="kSave">Save this night’s sales</button>` : d.note ? `<p class="muted" style="margin:0">Note: ${esc(d.note)}</p>` : ''}
    ${d.keyedByName ? `<p class="muted" style="margin:0">Last keyed by ${esc(d.keyedByName)}. Every change is kept in the audit log.</p>` : ''}
    <h2 style="margin:0">Credit (sold, not paid yet)</h2>
    ${Object.values(d.credit || {}).some(Boolean) || d.app.credit && Object.values(d.app.credit).some(Boolean) ? `<div class="lines-list">${cats.filter(([k]) => d.total.credit[k]).map(([k, l]) => row(esc(l), money(d.total.credit[k]))).join('')}</div>` : '<p class="muted" style="margin:0">None this night.</p>'}
    <button class="big ghost" id="toCredit">${d.canEdit ? 'Add a credit sale or a repayment' : 'Open the credit book'}</button>
    ${d.repaidPesewas ? `<p class="muted" style="margin:0">Credit repaid this night: ${money(d.repaidPesewas)} (money received, not a new sale).</p>` : ''}</div>`;
  $$('[data-dd]', el).forEach(b => b.onclick = () => go(`bk-day/${b.dataset.dd}`));
  $('#ddPick', el).onchange = e => e.target.value && go(`bk-day/${e.target.value}`);
  $('#toCredit', el).onclick = () => go('bk-credit');
  if (!d.canEdit) return;
  $('#kSave', el).onclick = async () => {
    const keyed = {};
    for (const c of d.keyedChannels) { keyed[c] = {}; for (const [k] of cats) { const v = $(`#k_${c}_${k}`, el).value.trim(); keyed[c][k] = v === '' ? '' : ghsIn(v); } }
    try { await busy($('#kSave', el), () => sapi('/api/ops/books/day', { method: 'POST', body: { date: d.date, keyed, note: $('#kNote', el).value } })); await dayView(el, d.date); say($('#kMsg', el), 'Saved.'); }
    catch (e) { say($('#kMsg', el), e.message, 'bad'); }
  };
}

// ── The credit book ──
export async function creditView(el) {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const c = await sapi('/api/ops/books/credit');
  const open = c.book.filter(x => x.owedPesewas), closed = c.book.filter(x => !x.owedPesewas);
  const item = x => `<div class="ln" style="${x.removed ? 'opacity:.5' : ''}"><span><b>${esc(x.customer)}</b>${x.phone ? ` · ${esc(x.phone)}` : ''}<br><small class="muted">${esc(x.date)} · ${esc(x.categoryLabel)} · ${money(x.amountPesewas)}${x.paidPesewas ? ` · ${money(x.paidPesewas)} repaid` : ''}${x.note ? ` · ${esc(x.note)}` : ''}${x.removed ? ` · taken off: ${esc(x.removedReason)}` : ''}</small>
    ${x.repayments.length ? `<br><small class="muted">${x.repayments.map(r => `${esc(r.date)} ${money(r.amountPesewas)} ${esc(r.method)}`).join(' · ')}</small>` : ''}</span>
    <span>${x.removed ? '' : x.owedPesewas ? `<b>${money(x.owedPesewas)}</b>` : st('paid', 'Paid')}${c.canEdit && x.owedPesewas ? `<br><button class="sbtn" data-repay="${esc(x.id)}">Repayment</button>` : ''}${c.canEdit && x.owedPesewas && !x.paidPesewas ? `<br><button class="sbtn" data-rmc="${esc(x.id)}">Take off</button>` : ''}</span></div>`;
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">Credit book</h1>
    <div class="pos-money"><div class="big-line ${c.totals.owedPesewas ? 'bad' : 'good'}" style="flex-wrap:wrap;gap:4px 12px"><span>Owed to the club</span><b>${money(c.totals.owedPesewas)}</b></div><p class="how">${c.totals.customers} customer${c.totals.customers === 1 ? '' : 's'} · credit is a sale, but not money received until it’s repaid</p></div>
    ${c.canEdit ? '<button class="big" id="crAdd">Add a credit sale</button>' : ''}<div id="crMsg"></div>
    <h2 style="margin:0">Still owing</h2>${open.length ? `<div class="lines-list">${open.map(item).join('')}</div>` : '<p class="muted" style="margin:0">Nobody owes from the credit book.</p>'}
    ${c.app.length ? `<h2 style="margin:0">Tabs closed as owed in the app</h2><div class="lines-list">${c.app.map(x => row(`<b>${esc(x.customer)}</b> <small class="muted">Tab ${esc(x.tabNumber)}</small>`, x.owedPesewas ? money(x.owedPesewas) : st('paid', 'Paid'), `${esc(x.date)} · waiter ${esc(x.waiter)} · ${money(x.amountPesewas)}${x.paidPesewas ? ` · ${money(x.paidPesewas)} paid` : ''}`)).join('')}</div><p class="muted" style="margin:0">These are paid through the bill link the customer got by text, and update by themselves.</p>` : ''}
    ${closed.length ? `<details class="fold"><summary>Paid or taken off (${closed.length})</summary><div class="lines-list">${closed.map(item).join('')}</div></details>` : ''}</div>`;
  if (!c.canEdit) return;
  const again = async msg => { await creditView(el); if (msg) say($('#crMsg', el), msg); };
  $('#crAdd', el).onclick = () => {
    const { box, close } = sheet(`<h2>Add a credit sale</h2><p class="muted" style="margin:0">Sold on the night, to be paid later. It counts in that night’s sales as credit.</p>
      <div class="sfield"><label for="cCu">Customer</label><input id="cCu" maxlength="80" autocomplete="off"></div>
      <div class="sfield"><label for="cPh">Phone (optional)</label><input id="cPh" inputmode="tel" maxlength="20"></div>
      ${moneyField('cAm', 'Amount (GHS)')}
      <div class="sfield"><label for="cCa">What was sold</label><select id="cCa">${Object.entries(c.categories).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
      <div class="sfield"><label for="cDa">Night</label><input id="cDa" type="date" value="${esc(today())}" max="${esc(today())}"></div>
      <div class="sfield"><label for="cNo">Note (optional)</label><input id="cNo" maxlength="200" placeholder="e.g. agreed to pay by Friday"></div>
      <div id="cMsg"></div><button class="big" id="cGo">Save</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Add a credit sale' });
    $('#cGo', box).onclick = async () => { try { await busy($('#cGo', box), () => sapi('/api/ops/books/credit', { method: 'POST', body: { customer: $('#cCu', box).value, phone: $('#cPh', box).value, amountPesewas: ghsIn($('#cAm', box).value), category: $('#cCa', box).value, date: $('#cDa', box).value, note: $('#cNo', box).value } })); close(); again('Credit sale saved.'); } catch (e) { say($('#cMsg', box), e.message, 'bad'); } };
  };
  $$('[data-repay]', el).forEach(b => b.onclick = () => {
    const x = c.book.find(y => y.id === b.dataset.repay);
    const { box, close } = sheet(`<h2>Repayment from ${esc(x.customer)}</h2>
      ${moneyField('rAm', 'Amount paid (GHS)', cedis(x.owedPesewas), `Owed: ${money(x.owedPesewas)}. Part payments are fine.`)}
      <div class="sfield"><label for="rMe">Paid with</label><select id="rMe">${Object.entries(c.methods).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
      <div class="sfield"><label for="rDa">Date paid</label><input id="rDa" type="date" value="${esc(today())}" max="${esc(today())}"></div>
      <div id="rMsg"></div><button class="big" id="rGo">Record repayment</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Record a repayment' });
    $('#rGo', box).onclick = async () => { try { const r = await busy($('#rGo', box), () => sapi('/api/ops/books/credit/repay', { method: 'POST', body: { id: x.id, amountPesewas: ghsIn($('#rAm', box).value), method: $('#rMe', box).value, date: $('#rDa', box).value } })); close(); again(r.owedPesewas ? `Saved. ${money(r.owedPesewas)} still owed.` : 'Saved. Paid in full.'); } catch (e) { say($('#rMsg', box), e.message, 'bad'); } };
  });
  $$('[data-rmc]', el).forEach(b => b.onclick = () => {
    const { box, close } = sheet(`<h2>Take off this credit sale</h2><p class="muted" style="margin:0">It stays on record, crossed out.</p><div class="sfield"><label for="xWhy">Why</label><input id="xWhy" maxlength="200" placeholder="e.g. entered twice"></div><div id="xMsg"></div><button class="big" id="xGo">Take it off</button><button class="big ghost" data-close>Cancel</button>`);
    $('#xGo', box).onclick = async () => { try { await busy($('#xGo', box), () => sapi('/api/ops/books/credit/remove', { method: 'POST', body: { id: b.dataset.rmc, reason: $('#xWhy', box).value } })); close(); again('Taken off.'); } catch (e) { say($('#xMsg', box), e.message, 'bad'); } };
  });
}

// ── The month's budget by code ──
export async function budgetBooksView(el, month) {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const s = await sapi(`/api/ops/books/budget${month ? `?month=${month}` : ''}`);
  const b = s.budget, [y, mo] = s.month.split('-').map(Number), shiftM = n => new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
  const groups = b ? [...new Set(b.lines.map(l => l.group || (l.kind === 'stock' ? 'Drinks' : 'Running costs')))] : [];
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">Budget by code</h1>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><button class="sbtn" data-mon="${shiftM(-1)}">← Before</button><b style="font-size:18px">${esc(s.label)}</b><button class="sbtn" data-mon="${shiftM(1)}">Next →</button></div>
    ${b ? `<div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Budget</span><b>${money(b.totalPesewas)}</b></div><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Used</span><b>${money(b.spentPesewas)}</b></div><div class="big-line ${b.leftPesewas < 0 ? 'bad' : 'good'}" style="flex-wrap:wrap;gap:4px 12px"><span>Left</span><b>${signed(b.leftPesewas)}</b></div>
      <p class="how">${st('paid', 'Approved')} ${esc(b.approvedNote)} Version ${b.version}${b.fileName ? ` from ${esc(b.fileName)}` : ''}, by ${esc(b.setByName)}. Spending inside a line and the month’s total goes through; over it waits for a director.</p></div>` : `<div class="say warn"><b>No budget for ${esc(s.label)} yet</b>${s.canEdit ? 'Upload the Excel file, or type the lines in.' : 'Finance uploads it.'} Until then, expenses this month follow the old rule (a limit per expense).</div>`}
    ${s.canEdit ? `<div class="btn-row"><label class="big" style="display:grid;place-items:center;cursor:pointer">Upload Excel / CSV<input type="file" id="bUp" accept=".xlsx,.csv" hidden></label><button class="big ghost" id="bType">${b ? 'Change lines' : 'Type it in'}</button></div>${b ? '<button class="mid" id="bMove">Move money between lines</button>' : ''}` : ''}<div id="bMsg"></div>
    ${b ? groups.map(g => { const ls = b.lines.filter(l => (l.group || (l.kind === 'stock' ? 'Drinks' : 'Running costs')) === g); return `<h2 style="margin:0">${esc(g)} <small class="muted">${money(ls.reduce((n, l) => n + l.leftPesewas, 0))} left of ${money(ls.reduce((n, l) => n + l.amountPesewas, 0))}</small></h2><div class="lines-list">
      ${ls.map(l => row(`<b>${esc(l.code)}</b> ${esc(l.name)}${l.over ? ` ${st('cancelled', 'Over')}` : l.usedPct >= 80 ? ` ${st('unpaid', `${l.usedPct}% used`)}` : ''}`, `<span class="${l.leftPesewas < 0 ? 'diff-neg' : ''}">${signed(l.leftPesewas)}</span><br><small class="muted">left</small>`, `budget ${money(l.amountPesewas)}${l.amountPesewas !== l.uploadedPesewas ? ` (was ${money(l.uploadedPesewas)})` : ''} · used ${money(l.spentPesewas)}${packNote(l)}`)).join('')}</div>`; }).join('') : ''}
    ${b && (b.outside.length || b.noCodePesewas || b.noCodeDrinksPesewas) ? `<details class="fold"><summary>Spent outside the budget lines</summary><div class="lines-list">${b.outside.map(x => row(`${esc(x.code)} ${esc(x.name)}`, money(x.spentPesewas), 'not in this month’s budget')).join('')}${b.noCodePesewas ? row('Expenses without a code', money(b.noCodePesewas), 'recorded before the budget was uploaded, or bills and salaries paid') : ''}${b.noCodeDrinksPesewas ? row('Drinks bought, not linked to a code', money(b.noCodeDrinksPesewas), 'link the drink to its BB/SB code under Set up') : ''}</div></details>` : ''}
    ${s.moves.length ? `<details class="fold"><summary>Money moved between lines (${s.moves.length})</summary><div class="lines-list">${s.moves.map(m => row(`${esc(m.fromCode)} → ${esc(m.toCode)}`, money(m.amountPesewas), `${esc(m.reason)} · ${esc(m.byName)} · ${esc(String(m.at).slice(0, 10))}`)).join('')}</div></details>` : ''}
    ${s.versions.length > 1 ? `<details class="fold"><summary>Earlier versions</summary><div class="lines-list">${s.versions.map(v => row(`Version ${v.version}`, money(v.totalPesewas), `${v.source === 'upload' ? `uploaded ${esc(v.fileName)}` : 'typed in'} · ${esc(v.setByName)} · ${esc(String(v.setAt).slice(0, 10))}`)).join('')}</div></details>` : ''}</div>`;
  $$('[data-mon]', el).forEach(x => x.onclick = () => go(`bk-budget/${x.dataset.mon}`));
  labelTables(el);
  if (!s.canEdit) return;
  const save = async (lines, extra, msgEl) => { const r = await sapi('/api/ops/books/budget', { method: 'POST', body: { month: s.month, lines, ...extra } }); await budgetBooksView(el, s.month); say($('#bMsg', el), `Saved: version ${r.version}, ${r.lines} lines, ${money(r.totalPesewas)}.`); return r; };
  $('#bUp', el).onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const parsed = budgetLines(await readSheets(file));
      if (!parsed.lines.length) return say($('#bMsg', el), 'No budget lines found. The file needs a “Budget Code” column and an amount (or quantity and unit cost).', 'bad');
      const total = parsed.lines.reduce((n, l) => n + l.amountPesewas, 0);
      const { box, close } = sheet(`<h2>Check before saving</h2><p class="muted" style="margin:0">${esc(file.name)} · read from ${esc(parsed.sheets.join(', '))}${parsed.skipped ? ` · ${parsed.skipped} row${parsed.skipped > 1 ? 's' : ''} skipped (no amount, or a code twice)` : ''}</p>
        <div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>${parsed.lines.length} lines for ${esc(s.label)}</span><b>${money(total)}</b></div></div>
        <div class="lines-list" style="max-height:40vh;overflow:auto">${parsed.lines.map(l => row(`${esc(l.code)} ${esc(l.name)}`, money(l.amountPesewas), l.qty != null && l.unitCostPesewas != null ? `${l.qty}${/^SB-/.test(l.code) ? ' crates' : ''} × ${money(l.unitCostPesewas)}` : '')).join('')}</div>
        <p class="muted" style="margin:0">Saving makes this the approved budget for ${esc(s.label)}${b ? ` (version ${b.version + 1}; version ${b.version} is kept)` : ''}. New codes are added to the list.</p>
        <div id="uMsg"></div><button class="big" id="uGo">Save as ${esc(s.label)}’s budget</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Check the budget', full: true });
      $('#uGo', box).onclick = async () => { try { await busy($('#uGo', box), () => save(parsed.lines, { source: 'upload', fileName: file.name })); close(); } catch (err) { say($('#uMsg', box), err.message, 'bad'); } };
    } catch (err) { say($('#bMsg', el), err.message, 'bad'); }
    e.target.value = '';
  };
  $('#bType', el).onclick = () => {
    const have = Object.fromEntries((b?.lines || []).map(l => [l.code, l.amountPesewas]));
    const codes = s.codes.filter(c => c.active || have[c.code] != null);
    if (!codes.length) return say($('#bMsg', el), 'There are no budget codes yet. Load the starting list under Set up first.', 'bad');
    const { box, close } = sheet(`<h2>Budget for ${esc(s.label)}</h2><p class="muted" style="margin:0">Leave blank the lines with no money this month.</p>
      ${codes.map(c => moneyField(`bl_${c.code}`, `${c.code} ${c.name}`, have[c.code] != null ? cedis(have[c.code]) : '')).join('')}
      <div id="tMsg"></div><button class="big" id="tGo">Save budget</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Budget', full: true });
    $('#tGo', box).onclick = async () => {
      const lines = codes.map(c => ({ code: c.code, name: c.name, kind: c.kind, amountPesewas: $(`#bl_${CSS.escape(c.code)}`, box).value.trim() === '' ? null : ghsIn($(`#bl_${CSS.escape(c.code)}`, box).value) })).filter(l => l.amountPesewas != null);
      try { await busy($('#tGo', box), () => save(lines, { source: 'manual' })); close(); } catch (err) { say($('#tMsg', box), err.message, 'bad'); }
    };
  };
  $('#bMove', el) && ($('#bMove', el).onclick = () => {
    const opts = list => list.map(x => `<option value="${esc(x.code)}">${esc(x.code)} ${esc(x.name)}${x.leftPesewas != null ? ` (${money(x.leftPesewas)} left)` : ''}</option>`).join('');
    const { box, close } = sheet(`<h2>Move money between lines</h2><p class="muted" style="margin:0">The month’s total stays ${money(b.totalPesewas)}. Every move is logged.</p>
      <div class="sfield"><label for="mvF">Take from</label><select id="mvF">${opts(b.lines.filter(l => l.leftPesewas > 0))}</select></div>
      <div class="sfield"><label for="mvT">Give to</label><select id="mvT">${opts([...b.lines, ...s.codes.filter(c => c.active && !b.lines.some(l => l.code === c.code))])}</select></div>
      ${moneyField('mvA', 'Amount (GHS)')}
      <div class="sfield"><label for="mvW">Why</label><input id="mvW" maxlength="200" placeholder="e.g. more deliveries this month"></div>
      <div id="mvM"></div><button class="big" id="mvGo">Move it</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Move money between lines' });
    $('#mvGo', box).onclick = async () => { try { await busy($('#mvGo', box), () => sapi('/api/ops/books/budget/move', { method: 'POST', body: { month: s.month, fromCode: $('#mvF', box).value, toCode: $('#mvT', box).value, amountPesewas: ghsIn($('#mvA', box).value), reason: $('#mvW', box).value } })); close(); await budgetBooksView(el, s.month); say($('#bMsg', el), 'Moved.'); } catch (e) { say($('#mvM', box), e.message, 'bad'); } };
  });
}

// ── The drinks stock check ──
// arg: a saved check's id, or new, or new:FROM:TO (a new check for those nights).
export async function stockCheckView(el, arg = 'new') {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const [cid, nf, nt] = String(arg || 'new').split(':');
  const s = await sapi(`/api/ops/books/stock${cid !== 'new' ? `?id=${encodeURIComponent(cid)}` : nf && nt ? `?from=${nf}&to=${nt}` : ''}`);
  const c = s.check, t = c.totals, edit = s.canEdit;
  const n = v => (v === '' || v == null ? '' : String(v));
  const cell = (i, k, v, label) => edit ? `<input class="sc-in" data-i="${i}" data-k="${k}" inputmode="${c.rows[i].perPack > 1 ? 'text' : 'decimal'}" value="${esc(n(v))}" aria-label="${esc(label)}${c.rows[i].perPack > 1 ? ' (bottles, or crates like 3c)' : ''}" style="width:72px;min-height:40px">` : esc(n(v));
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">Drinks stock check</h1>
    <p class="muted" style="margin:0">Should have sold = opening + bought − broken or given free − closing. At the selling price, that’s what the drinks should have brought in.</p>
    ${s.list.length ? `<div class="sfield"><label for="scPick">Checks</label><select id="scPick"><option value="new" ${!c.id ? 'selected' : ''}>New check</option>${s.list.map(x => `<option value="${esc(x.id)}" ${x.id === c.id ? 'selected' : ''}>${esc(x.from)} to ${esc(x.to)} · ${esc(x.byName)}</option>`).join('')}</select></div>` : ''}
    <div class="btn-row"><div class="sfield"><label for="scF">First night</label><input type="date" id="scF" value="${esc(c.from)}" ${edit ? '' : 'disabled'}></div><div class="sfield"><label for="scT">Last night</label><input type="date" id="scT" value="${esc(c.to)}" ${edit ? '' : 'disabled'}></div></div>
    ${!c.id && c.openingFrom ? `<p class="muted" style="margin:0">Opening stock is the closing count of the last check (${esc(c.openingFrom)}).</p>` : ''}
    <div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Drinks should have brought in</span><b>${money(t.expectedPesewas)}</b></div><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Drinks sales recorded</span><b>${money(t.recordedPesewas)}</b></div>
      <div class="big-line ${t.flagged ? 'bad' : 'good'}" style="flex-wrap:wrap;gap:4px 12px"><span>${t.gapPesewas >= 0 ? 'Missing' : 'More recorded than expected'}</span><b>${money(Math.abs(t.gapPesewas))}${t.expectedPesewas ? ` <small>(${Math.abs(t.gapPct)}%)</small>` : ''}</b></div>
      <p class="how">Recorded = the app’s drinks sales (${money(c.appRecordedPesewas)}) plus drinks finance keyed in or sold on credit for those nights.${t.notCounted ? ` ${t.notCounted} drink${t.notCounted > 1 ? 's have' : ' has'} no closing count and ${t.notCounted > 1 ? 'are' : 'is'} left out.` : ''}</p></div>
    ${t.flagged ? `<div class="say bad"><b>Check this</b>${c.rows.some(r => r.negative) ? 'Some drinks show more left than there should be: check the counts and purchases. ' : ''}${Math.abs(t.gapPesewas) ? `The gap is ${money(Math.abs(t.gapPesewas))}. Were sales made outside the app not keyed in, drinks given free, or stock missing?` : ''}</div>` : t.counted ? '<div class="say good">Stock and sales agree.</div>' : ''}
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Drink</th><th class="num">Opening</th><th class="num">Bought</th><th class="num">Broken / free</th><th class="num">Closing</th><th class="num">Cost</th><th class="num">Price</th><th class="num">Should have sold</th><th class="num">Value</th></tr></thead><tbody>
      ${c.rows.map((r, i) => `<tr><td>${esc(r.name)}${r.perPack > 1 ? `<br><small class="muted">crate of ${r.perPack}</small>` : ''}${c.appSoldByProduct?.[r.productId] ? `<br><small class="muted">app sold ${c.appSoldByProduct[r.productId]}</small>` : ''}</td><td class="num">${cell(i, 'opening', r.opening, `${r.name} opening`)}</td><td class="num">${cell(i, 'purchases', r.purchases, `${r.name} bought`)}</td><td class="num">${cell(i, 'waste', r.waste, `${r.name} broken or free`)}</td><td class="num">${cell(i, 'closing', r.closing, `${r.name} closing`)}</td>
        <td class="num">${edit ? `<input class="sc-in" data-i="${i}" data-k="cost" inputmode="decimal" value="${esc(cedis(r.costPesewas))}" aria-label="${esc(r.name)} cost (GHS)" style="width:80px;min-height:40px">` : money(r.costPesewas)}</td><td class="num">${edit ? `<input class="sc-in" data-i="${i}" data-k="price" inputmode="decimal" value="${esc(cedis(r.pricePesewas))}" aria-label="${esc(r.name)} price (GHS)" style="width:80px;min-height:40px">` : money(r.pricePesewas)}</td>
        <td class="num ${r.negative ? 'diff-neg' : ''}">${r.shouldHaveSold == null ? '—' : r.shouldHaveSold}</td><td class="num">${r.expectedPesewas == null ? '—' : money(r.expectedPesewas)}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted" style="margin:0">Counts are in bottles. For drinks bought in crates you can type crates: <b>3c</b> is 3 crates, <b>3c 5</b> is 3 crates and 5 bottles. Cost and price are in cedis, per bottle. Bought and broken fill in from the stock records; change them if they’re wrong. Closing stock at cost: ${money(t.closingValuePesewas)}.</p>
    ${edit ? `<div class="sfield"><label for="scN">Note (optional)</label><input id="scN" maxlength="300" value="${esc(c.note)}"></div><div id="scMsg"></div><button class="big" id="scSave">${c.id ? 'Save changes' : 'Save the check'}</button>` : ''}</div>`;
  labelTables(el);
  $('#scPick', el) && ($('#scPick', el).onchange = e => go(`bk-stock/${e.target.value}`));
  if (!edit) return;
  const rows = c.rows.map(r => ({ ...r }));
  $$('.sc-in', el).forEach(inp => inp.oninput = () => {
    const r = rows[inp.dataset.i], k = inp.dataset.k, v = inp.value.trim();
    if (k === 'cost') r.costPesewas = ghsIn(v || '0'); else if (k === 'price') r.pricePesewas = ghsIn(v || '0'); else r[k] = bottlesOf(v, r.perPack || 1);
  });
  if (!c.id) for (const k of ['scF', 'scT']) $(`#${k}`, el).onchange = () => { const f = $('#scF', el).value, to = $('#scT', el).value; if (f && to && f <= to) go(`bk-stock/new:${f}:${to}`); };
  $('#scSave', el).onclick = async () => {
    try {
      const r = await busy($('#scSave', el), () => sapi('/api/ops/books/stock', { method: 'POST', body: { id: c.id || undefined, from: $('#scF', el).value, to: $('#scT', el).value, note: $('#scN', el).value,
        lines: rows.map(x => ({ productId: x.productId, name: x.name, opening: x.opening, purchases: x.purchases, waste: x.waste, closing: x.closing, costPesewas: x.costPesewas, pricePesewas: x.pricePesewas, perPack: x.perPack || 1 })) } }));
      if (c.id) { await stockCheckView(el, c.id); say($('#scMsg', el), 'Saved.'); } else go(`bk-stock/${r.id}`);
    } catch (e) { say($('#scMsg', el), e.message, 'bad'); }
  };
}
// ── Set up: accounts, codes, opening balance ──
export async function setupView(el) {
  el.innerHTML = '<div class="loading">Loading…</div>';
  const [s, st_] = await Promise.all([sapi('/api/ops/books/setup'), sapi('/api/ops/books/settings')]);
  const o = st_.settings, edit = s.canEdit;
  const codesBy = s.codes.reduce((m, c) => { (m[c.group || c.kind] ||= []).push(c); return m; }, {});
  el.innerHTML = `<div style="display:grid;gap:14px"><h1 style="margin:0">Set up the books</h1>
    <h2 style="margin:0">Opening balance</h2>
    ${o ? `<div class="pos-money"><div class="big-line" style="flex-wrap:wrap;gap:4px 12px"><span>Opening balance, ${esc(o.openingDate)}</span><b>${signed(o.openingPesewas)}</b></div><p class="how">Bank, MoMo and cash together. Set by ${esc(o.byName)}${o.note ? ` · ${esc(o.note)}` : ''}. Expected money starts from here.</p></div>` : '<p class="muted" style="margin:0">Not set yet. Expected money needs it.</p>'}
    ${edit ? `<button class="mid" id="obSet">${o ? 'Change the opening balance' : 'Enter the opening balance'}</button>` : ''}
    ${!s.codes.length && !s.accounts.length && edit ? `<div class="say warn"><b>Start with the club’s list</b>Loads ${s.starter.accounts} accounts and ${s.starter.codes} budget codes from the December budget file. You can change, add or retire any of them afterwards.</div><button class="big" id="stLoad">Load the starting list</button>` : ''}
    <div id="suMsg"></div>
    <h2 style="margin:0">Budget codes (${s.codes.length})</h2>
    ${edit ? '<button class="mid" id="cdAdd">Add a budget code</button>' : ''}
    ${Object.entries(codesBy).map(([g, list]) => `<details class="fold"><summary>${esc(g)} (${list.length})</summary><div class="lines-list">${list.map(c => `<div class="ln ${edit ? 'tap' : ''}" data-code="${esc(c.code)}" style="${c.active ? '' : 'opacity:.5'}"><span><b>${esc(c.code)}</b> ${esc(c.name)}<br><small class="muted">Account ${esc(c.glCode || '—')}${c.kind === 'stock' ? ` · ${c.perPack > 1 ? `crate of ${c.perPack}` : 'single bottles'} · ${c.productId ? `drink: ${esc(s.products.find(p => p.id === c.productId)?.name || '?')}` : 'not linked to a drink'}` : ` · in Money as ${esc(s.categories[c.category] || c.category)}`}${c.active ? '' : ' · retired'}</small></span><span></span></div>`).join('')}</div></details>`).join('') || '<p class="muted" style="margin:0">None yet.</p>'}
    <h2 style="margin:0">Chart of accounts (${s.accounts.length})</h2>
    ${edit ? '<button class="mid" id="acAdd">Add an account</button>' : ''}
    ${s.accounts.length ? `<details class="fold"><summary>See the accounts</summary><div class="lines-list">${s.accounts.map(a => `<div class="ln ${edit ? 'tap' : ''}" data-acct="${esc(a.code)}" style="${a.active ? '' : 'opacity:.5'}"><span><b>${esc(a.code)}</b> ${esc(a.name)}<br><small class="muted">${esc(a.type)} · ${esc(a.normal)}${a.purpose ? ` · ${esc(a.purpose)}` : ''}${a.active ? '' : ' · retired'}</small></span><span></span></div>`).join('')}</div></details>` : ''}
    <p class="muted" style="margin:0">Codes and accounts are never deleted or reused: retire them instead, and old records keep pointing to them. The accountant should check the chart before the full ledger is switched on (a later phase).</p></div>`;
  if (!edit) return;
  const again = async msg => { await setupView(el); if (msg) say($('#suMsg', el), msg); };
  $('#stLoad', el) && ($('#stLoad', el).onclick = async () => { try { const r = await busy($('#stLoad', el), () => sapi('/api/ops/books/starter', { method: 'POST', body: {} })); again(`Loaded ${r.accounts} accounts and ${r.codes} codes.`); } catch (e) { say($('#suMsg', el), e.message, 'bad'); } });
  $('#obSet', el).onclick = () => {
    const { box, close } = sheet(`<h2>Opening balance</h2><p class="muted" style="margin:0">All the money the club had at the end of a day: bank, MoMo and cash together. Expected money is worked out from here.</p>
      ${moneyField('obA', 'Amount (GHS)', o ? cedis(o.openingPesewas) : '')}<div class="sfield"><label for="obD">At the end of</label><input id="obD" type="date" value="${esc(o?.openingDate || today())}" max="${esc(today())}"></div>
      <div class="sfield"><label for="obN">Note (optional)</label><input id="obN" maxlength="200" value="${esc(o?.note || '')}" placeholder="e.g. bank 12,000 + MoMo 3,000 + cash 1,500"></div>
      <div id="obM"></div><button class="big" id="obGo">Save</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Opening balance' });
    $('#obGo', box).onclick = async () => { try { await busy($('#obGo', box), () => sapi('/api/ops/books/settings', { method: 'POST', body: { openingPesewas: ghsIn($('#obA', box).value), openingDate: $('#obD', box).value, note: $('#obN', box).value } })); close(); again('Saved.'); } catch (e) { say($('#obM', box), e.message, 'bad'); } };
  };
  const codeSheet = c => {
    const isNew = !c;
    const { box, close } = sheet(`<h2>${isNew ? 'New budget code' : `${esc(c.code)}`}</h2>
      ${isNew ? '<div class="sfield"><label for="cdC">Code</label><input id="cdC" maxlength="20" placeholder="e.g. EX-17"><span class="hint">Never reused once given.</span></div>' : ''}
      <div class="sfield"><label for="cdN">What it’s for</label><input id="cdN" maxlength="80" value="${esc(c?.name || '')}"></div>
      <div class="sfield"><label for="cdK">Kind</label><select id="cdK"><option value="expense" ${c?.kind !== 'stock' ? 'selected' : ''}>Running cost (expenses)</option><option value="stock" ${c?.kind === 'stock' ? 'selected' : ''}>Drinks bought (stock)</option></select></div>
      <div class="sfield"><label for="cdG">Account</label><select id="cdG"><option value="">None yet</option>${s.accounts.filter(a => a.active || a.code === c?.glCode).map(a => `<option value="${esc(a.code)}" ${a.code === c?.glCode ? 'selected' : ''}>${esc(a.code)} ${esc(a.name)}</option>`).join('')}</select></div>
      <div class="sfield" id="cdCatF"><label for="cdCat">Shows in Money as</label><select id="cdCat">${Object.entries(s.categories).map(([k, v]) => `<option value="${k}" ${k === c?.category ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
      <div class="sfield" id="cdPF"><label for="cdP">The drink</label><select id="cdP"><option value="">Not linked</option>${s.products.map(p => `<option value="${esc(p.id)}" ${p.id === c?.productId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select><span class="hint">Drinks bought count against this code.</span></div>
      <div class="sfield" id="cdPkF"><label for="cdPk">Bottles per crate</label><input id="cdPk" inputmode="numeric" maxlength="3" value="${esc(String(c?.perPack || 1))}"><span class="hint">24 for small bottles bought in crates; 1 if bought singly. The budget’s quantity and unit cost for this code are per crate.</span></div>
      <div class="sfield"><label for="cdGr">Group</label><input id="cdGr" maxlength="40" value="${esc(c?.group || '')}" placeholder="e.g. Big bottles, Running costs"></div>
      ${isNew ? '' : `<label class="check"><input type="checkbox" id="cdA" ${c.active ? 'checked' : ''}> In use (untick to retire it)</label>`}
      <div id="cdM"></div><button class="big" id="cdGo">Save</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Budget code' });
    const kind = () => { const st = $('#cdK', box).value === 'stock'; $('#cdCatF', box).hidden = st; $('#cdPF', box).hidden = !st; $('#cdPkF', box).hidden = !st; };
    $('#cdK', box).onchange = kind; kind();
    $('#cdGo', box).onclick = async () => { try { await busy($('#cdGo', box), () => sapi('/api/ops/books/code', { method: 'POST', body: { isNew, code: isNew ? $('#cdC', box).value : c.code, name: $('#cdN', box).value, kind: $('#cdK', box).value, glCode: $('#cdG', box).value, category: $('#cdCat', box).value, productId: $('#cdP', box).value, perPack: $('#cdPk', box).value, group: $('#cdGr', box).value, active: isNew ? true : $('#cdA', box).checked } })); close(); again('Saved.'); } catch (e) { say($('#cdM', box), e.message, 'bad'); } };
  };
  $('#cdAdd', el).onclick = () => codeSheet(null);
  $$('[data-code]', el).forEach(x => x.onclick = () => codeSheet(s.codes.find(c => c.code === x.dataset.code)));
  const acctSheet = a => {
    const isNew = !a;
    const { box, close } = sheet(`<h2>${isNew ? 'New account' : `Account ${esc(a.code)}`}</h2>
      ${isNew ? '<div class="sfield"><label for="acC">Code</label><input id="acC" inputmode="numeric" maxlength="6" placeholder="e.g. 6140"></div>' : ''}
      <div class="sfield"><label for="acN">Name</label><input id="acN" maxlength="80" value="${esc(a?.name || '')}"></div>
      <div class="sfield"><label for="acT">Type</label><select id="acT">${s.accountTypes.map(t => `<option ${t === a?.type ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
      <div class="sfield"><label for="acP">Purpose (optional)</label><input id="acP" maxlength="200" value="${esc(a?.purpose || '')}"></div>
      ${isNew ? '' : `<label class="check"><input type="checkbox" id="acA" ${a.active ? 'checked' : ''}> In use (untick to retire it)</label>`}
      <div id="acM"></div><button class="big" id="acGo">Save</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Account' });
    $('#acGo', box).onclick = async () => { try { await busy($('#acGo', box), () => sapi('/api/ops/books/account', { method: 'POST', body: { isNew, code: isNew ? $('#acC', box).value : a.code, name: $('#acN', box).value, type: $('#acT', box).value, purpose: $('#acP', box).value, active: isNew ? true : $('#acA', box).checked } })); close(); again('Saved.'); } catch (e) { say($('#acM', box), e.message, 'bad'); } };
  };
  $('#acAdd', el).onclick = () => acctSheet(null);
  $$('[data-acct]', el).forEach(x => x.onclick = () => acctSheet(s.accounts.find(a => a.code === x.dataset.acct)));
}
