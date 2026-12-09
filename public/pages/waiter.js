// waiter.html: a waiter's screen. Every step is one tap, and the waiter is never stuck on a table.
//   New tab: drinks + table (+ the customer's phone) → Send to bar → back to My tables, free to
//     start another tab or a quick sale. The bar hands the drinks over → "I got them" → on the tab.
//   Back on the tab: Add drinks, or Close tab. A drink to return or swap: "Return or swap".
//   Close tab: "Cash or MoMo?" Cash: take it, the tab closes, the receipt is texted. MoMo: a prompt
//     goes to the customer's phone and the invoice (with its pay link) is texted; it closes itself
//     once paid.
//   Quick sale: pick drinks → Cash or MoMo → the bar makes it → "I got them" → done.
// "Bookings": booked tables and the bottles they paid for. "My report": sales, cash, hand in, submit.
import { $, $$, esc, tableBillLines, normalizePhone, loadFee, paystackOk, paystackLimit, momoDirectOff, walletOk, walletQr, outsideExtra } from '../app.js';
loadFee().catch(() => {});
import { requireStaff, staffHeader, sapi } from '../staff.js';
import { qrSvg } from '../ticket-art.js';
import { sheet, say, st, every, bottomNav, busy, ghsIn, moneyField, money, when, backBar, bindBackBar, returnTo, pasteMomoButton, upcomingBookings, tableSpend } from '../lib/ops-ui.js';
import { drinkPicker, paySheet, handInCash, tipBox, tipSheet, tipSaid } from '../lib/sell.js';

const user = await requireStaff(['waitStaff', 'eventManager', 'superAdmin', 'director', 'manager']);
staffHeader(user, 'Tables');
const app = $('#app');
// Waiters take cash (and hand it to the bar); so do managers serving tables.
const canCash = ['waitStaff', 'eventManager', 'superAdmin', 'director', 'manager'].includes(user.role) || user.me?.canCollectCash === true;
let stop = null;
const nav = bottomNav([['tabs', 'My tables'], ['tables', 'Bookings'], ['report', 'My report']], k => { location.hash = k; });

function route() {
  if (stop) { stop(); stop = null; }
  const [k, arg] = location.hash.slice(1).split('/');
  nav.setActive(['tab', 'add', 'quick', 'order'].includes(k) ? 'tabs' : k || 'tabs');
  scrollTo(0, 0);
  if (k === 'tab') return tabView(arg);
  if (k === 'add') return takeOrder(arg);
  if (k === 'order') return takeOrder();
  if (k === 'quick') return quickSale();
  if (k === 'tables') return bookings();
  if (k === 'report') return report();
  return tabsList();
}
addEventListener('hashchange', route);
const fail = e => { app.innerHTML = `<div class="say bad" role="alert"><b>Couldn’t load</b>${esc(e.message)}</div><button class="big ghost" id="retry">Try again</button>`; $('#retry').onclick = route; };

// ── My tabs ──
async function tabsList() {
  app.innerHTML = `<h1>My tables</h1>
    <div id="msg"></div>
    <div class="btn-row"><button class="big" id="newTab">New tab</button><button class="big ghost" id="quick">Quick sale</button></div>
    <div id="qrCash"></div>
    <div class="cards" id="list"><div class="loading">Loading…</div></div>
    <button class="mid ghost" id="tipOnly">Record a tip (no bill)</button>`;
  $('#newTab').onclick = () => { location.hash = 'order'; };
  $('#quick').onclick = () => { location.hash = 'quick'; };
  $('#tipOnly').onclick = () => tipSheet(sapi, user.uid, m => say($('#msg'), m));
  const flash = sessionStorage.getItem('waiter-flash'); if (flash) { sessionStorage.removeItem('waiter-flash'); say($('#msg'), flash); }
  stop = every(15000, async alive => {
    const [{ tabs }, q] = await Promise.all([sapi('/api/ops/tabs'), canCash ? sapi('/api/bar/queue').catch(() => null) : null]);
    if (!alive()) return;
    // QR customers paying cash: whoever serves them takes it (code on their phone).
    const due = q?.cashDue || [];
    $('#qrCash').innerHTML = due.length ? `<h2>QR orders paying cash</h2><div class="cards">${due.map(o => `<div class="tcard warn" style="cursor:default"><span class="row"><span class="t">${esc(o.spot ? `Table ${o.spot}` : 'QR order')} · code ${esc(o.pickupCode)}</span><span class="amt">${money(o.totalPesewas)}</span></span>
      <span class="sub">${o.lines.map(l => `${l.qty} × ${esc(l.name)}`).join(', ')} · phone …${esc(o.phoneLast4)}</span>
      <span class="btn-row"><button type="button" class="mid okc" data-qrcash="${esc(o.id)}">Cash received · ${money(o.totalPesewas)}</button></span></div>`).join('')}</div>` : '';
    $$('[data-qrcash]').forEach(b => b.onclick = async () => {
      if (!confirm('Check the code on the customer’s phone. Cash received?')) return;
      try { const r = await busy(b, () => sapi('/api/bar/order', { method: 'POST', body: { orderId: b.dataset.qrcash, action: 'cash' } })); b.closest('.tcard')?.remove(); if (!$('[data-qrcash]')) $('#qrCash').innerHTML = ''; say($('#msg'), r.message || 'Cash recorded.'); }
      catch (e) { say($('#msg'), e.message, 'bad'); }
    });
    const open = tabs.filter(t => t.status === 'open'), done = tabs.filter(t => t.status !== 'open');
    nav.setDot('tabs', open.length || 0);
    $('#list').innerHTML = (open.length ? open.map(card).join('') : '<div class="empty-box"><b>No open tabs</b>Tap “New tab” when a table or customer orders.</div>')
      + (done.length ? `<details class="fold"><summary>Closed tonight (${done.length})</summary><div class="cards">${done.map(card).join('')}</div></details>` : '');
    $$('[data-tab]').forEach(b => b.onclick = () => { location.hash = `tab/${b.dataset.tab}`; });
    $$('[data-more]').forEach(b => b.onclick = () => { location.hash = `add/${b.dataset.more}`; });
    $$('[data-pay]').forEach(b => b.onclick = async () => {
      try { const { tab } = await busy(b, () => sapi(`/api/ops/tab?id=${encodeURIComponent(b.dataset.pay)}`), 'Opening…'); closeSheet(tab); }
      catch (e) { say($('#msg'), e.message, 'bad'); }
    });
    $$('[data-void]').forEach(b => b.onclick = async () => {
      if (!confirm('Discard this empty tab? Nothing was ordered on it.')) return;
      try { await busy(b, () => sapi('/api/ops/tabs/void', { method: 'POST', body: { tabId: b.dataset.void } }), 'Discarding…'); b.closest('.tcard')?.remove(); }
      catch (e) { say($('#msg'), e.message, 'bad'); }
    });
  });
}
// An open tab on My tables: its two next steps right on it.
const card = t => t.status !== 'open' || t.quick ? doneCard(t) : `<div class="tcard ${t.openRounds ? 'warn' : ''}" style="cursor:default">
  <button type="button" class="tcard-open" data-tab="${esc(t.id)}"><span class="row"><span class="t">${esc(t.label)} · ${esc(t.table)}</span><span class="amt">${money(t.bill.balancePesewas || t.bill.totalPesewas)}</span></span>
  <span class="row"><span class="sub">${t.customerName ? `${esc(t.customerName)} · ` : ''}${t.openRounds ? `${t.openRounds} order${t.openRounds > 1 ? 's' : ''} at the bar` : 'All with you'}</span>${st(t.payStatus, t.payLabel)}</span></button>
  <span class="btn-row"><button type="button" class="mid" data-more="${esc(t.id)}">Add drinks</button><button type="button" class="mid okc" data-pay="${esc(t.id)}">Close tab</button>${!t.openRounds && t.payStatus === 'empty' ? `<button type="button" class="mid" data-void="${esc(t.id)}">Discard</button>` : ''}</span></div>`;
const doneCard = t => `<button class="tcard ${t.status !== 'open' ? 'done' : t.openRounds ? 'warn' : ''}" data-tab="${esc(t.id)}">
  <span class="row"><span class="t">${esc(t.label)} · ${esc(t.table)}</span><span class="amt">${money(t.bill.balancePesewas || t.bill.totalPesewas)}</span></span>
  <span class="row"><span class="sub">${t.customerName ? `${esc(t.customerName)} · ` : ''}${t.status === 'owed' ? `Owed by ${esc(t.customerName || 'the customer')}` : t.status !== 'open' ? 'Closed' : t.openRounds ? `${t.openRounds} order${t.openRounds > 1 ? 's' : ''} at the bar` : 'Add drinks or close'}</span>${st(t.payStatus, t.payLabel)}</span></button>`;

// ── One tab: Add drinks or Close tab, the orders to collect, the bill ──
async function tabView(id) {
  app.innerHTML = '<div class="loading">Loading…</div>';
  let t;
  const draw = async (alive = () => true) => {
    const fresh = (await sapi(`/api/ops/tab?id=${encodeURIComponent(id)}`)).tab;
    if (!alive()) return;
    t = fresh;
    const b = t.bill;
    const open = t.status === 'open';
    app.innerHTML = `${backBar('', 'tabs')}
      <div class="row" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><h1>${esc(t.label)} · ${esc(t.table)}</h1>${st(t.payStatus, t.payLabel)}</div>
      ${t.booking ? `<p class="lead" style="margin:0">Booked table <b>${esc(t.booking.code)}</b> · ${esc(t.booking.packageName)} · minimum spend ${money(t.booking.minSpendPesewas)}${t.booking.prepaidPesewas ? ` (${esc(t.booking.how.toLowerCase())}: ${money(t.booking.prepaidPesewas)})` : ''}</p>` : ''}
      ${t.booking && (t.booking.bottles?.length || t.booking.drinkRequest) ? `<div class="say" style="margin-top:4px"><b>Pre-ordered</b>${t.booking.bottles?.length ? `<ul style="margin:4px 0 0;padding-left:18px">${t.booking.bottles.map(b => `<li><b>${b.quantity}×</b> ${esc(b.name)}</li>`).join('')}</ul>` : ''}${t.booking.drinkRequest ? `<p style="margin:4px 0 0;font-size:14px">${esc(t.booking.drinkRequest)}</p>` : ''}${t.booking.bottles?.length && open ? `<div class="btn-row" style="margin-top:8px"><button class="mid" id="sendBookingDrinks">Send pre-ordered drinks to bar</button></div><div id="bdMsg"></div>` : ''}</div>` : ''}
      ${t.customerName || t.customerPhoneHint ? `<p class="lead">${esc(t.customerName)}${t.customerPhoneHint ? ` · ${esc(t.customerPhoneHint)}` : ''}</p>` : ''}
      <div id="msg"></div>
      ${open && t.quick ? '<div class="say warn"><b>Quick sale</b>Collect the drinks at the bar. It closes by itself when the bar hands them over.</div>' : ''}
      ${open && !t.quick ? `<div class="pay-now"><b>${money(b.balancePesewas)} ${b.paidPesewas && !b.balancePesewas ? 'paid' : 'so far'}</b>
        <div class="btn-row"><button class="big ghost" id="add">Add drinks</button><button class="big" id="close">Close tab</button>${b.status === 'empty' && !t.openRounds ? '<button class="big ghost" id="voidTab">Discard tab</button>' : ''}</div>
        ${b.balancePesewas && canCash ? `<button class="big ghost" id="cash">${momoDirectOff() ? 'Customer paid cash' : 'Customer paid (cash or MoMo)'}</button>` : ''}
        ${atBarOf(t).length ? `<span class="sub">${atBarOf(t).length} order${atBarOf(t).length > 1 ? 's' : ''} still at the bar (below).</span>` : ''}</div>` : ''}
      ${open && t.walletWait ? '<div class="say warn"><b>Waiting for MoMo to the wallet</b>A manager confirms it when the money arrives; the tab then closes by itself.</div>' : ''}
      ${!open ? `<div class="say ${t.status === 'closed' ? 'good' : 'warn'}"><b>${t.status === 'closed' ? 'Closed' : 'Written off'}</b>This tab is finished.</div>` : ''}
      <h2>Orders</h2>
      <div class="cards">${t.rounds.map(roundCard).join('') || '<div class="empty-box"><b>No drinks yet</b>Tap “Add drinks”.</div>'}</div>
      <h2>Bill</h2>
      <div class="lines-list">${b.lines.map(l => `<div class="ln"><span>${l.qty} × ${esc(l.name)}</span><span>${money(l.amountPesewas)}</span></div>`).join('')}
        ${b.discountPesewas ? `<div class="ln"><span>Discount</span><span>−${money(b.discountPesewas)}</span></div>` : ''}${tableBillLines(b)}
        <div class="ln total"><span>Total</span><span>${money(b.totalPesewas)}</span></div>
        <div class="ln"><span>Paid${t.payments.length ? ` <small>(${t.payments.map(p => `${p.method === 'cash' ? 'cash' : 'MoMo'} ${money(p.amountPesewas)}`).join(', ')})</small>` : ''}</span><span>${money(b.paidPesewas)}</span></div>
        <div class="ln total"><span>Still to pay</span><span>${money(b.balancePesewas)}</span></div></div>
      ${open && !t.quick ? `<details class="fold"><summary>More</summary><div class="btn-row" style="margin-top:10px">
        ${b.balancePesewas ? '<button class="mid" id="showBill">Show QR to pay</button><button class="mid" id="invoice">Text the invoice now</button>' : ''}
        <button class="mid" id="ask">Ask for a discount</button>${t.booking ? '' : '<button class="mid" id="linkBk">It’s a booked table</button>'}</div></details>` : ''}`;
    bindBackBar(app);
    const flash = sessionStorage.getItem('waiter-flash'); if (flash) { sessionStorage.removeItem('waiter-flash'); say($('#msg'), flash); }
    $('#add') && ($('#add').onclick = () => { location.hash = `add/${t.id}`; });
    $('#close') && ($('#close').onclick = () => closeSheet(t));
    $('#voidTab') && ($('#voidTab').onclick = async () => {
      if (!confirm('Discard this tab? Nothing was ordered on it and it will be removed from your list.')) return;
      try { await busy($('#voidTab'), () => sapi('/api/ops/tabs/void', { method: 'POST', body: { tabId: t.id } }), 'Discarding…'); returnTo('tabs'); }
      catch (e) { say($('#msg'), e.message, 'bad'); }
    });
    $('#showBill') && ($('#showBill').onclick = () => showBill(t));
    $('#cash') && ($('#cash').onclick = () => takePayment(t));
    $('#invoice') && ($('#invoice').onclick = async e => {
      if (!t.customerPhoneHint) return sendInvoice(t);
      try { const r = await busy(e.currentTarget, () => sapi('/api/ops/tabs/text-bill', { method: 'POST', body: { tabId: t.id } }), 'Sending…'); say($('#msg'), r.sent ? `Invoice texted to ${r.phoneHint}.` : 'The text didn’t send. Show the QR instead.', r.sent ? 'good' : 'bad'); }
      catch (er) { say($('#msg'), er.message, 'bad'); }
    });
    $('#ask') && ($('#ask').onclick = () => askManager(t));
    $('#linkBk') && ($('#linkBk').onclick = () => linkBookingSheet(t, () => draw()));
    $('#sendBookingDrinks') && ($('#sendBookingDrinks').onclick = async e => {
      const lines = (t.booking.bottles || []).map(b => ({ productId: b.id, qty: b.quantity }));
      try {
        await busy(e.currentTarget, () => sapi('/api/ops/tabs/order', { method: 'POST', body: { tabId: t.id, lines, note: t.booking.drinkRequest || undefined } }), 'Sending…');
        say($('#bdMsg'), 'Pre-ordered drinks sent to the bar.', 'good');
        setTimeout(() => draw(), 1500);
      } catch (er) { say($('#bdMsg'), er.message, 'bad'); }
    });
    $$('[data-act]').forEach(btn => btn.onclick = () => roundAct(btn.dataset.r, btn.dataset.act, t));
  };
  stop = every(10000, alive => { if (document.querySelector('.sheet-back')) return; return draw(alive).catch(e => alive() && fail(e)); });
}

// A table that was booked (reserved online, or paid at the gate): link its booking to this bill, so
// the table's minimum spend counts and what it already paid comes off.
async function linkBookingSheet(t, done) {
  let list = [];
  try { list = (await sapi('/api/ops/tables')).tables.filter(x => x.arrived && !x.tabNumber); } catch (e) { return say($('#msg'), e.message, 'bad'); }
  const { box, close } = sheet(`<h2>Which booking is this table?</h2>
    ${list.length ? `<div class="rows">${list.map(x => `<button class="row-btn" type="button" data-bk="${esc(x.orderId)}"><span class="t">${esc(x.name)}${x.tableNumber ? ` · table ${esc(x.tableNumber)}` : ''}</span><span class="s">${esc(x.code)} · ${esc(x.packageName)} · minimum ${money(x.minSpendPesewas)}</span></button>`).join('')}</div>`
      : '<p class="muted" style="margin:0">No seated table booking without a bill. The door or the gate seats the table first.</p>'}
    <div id="bkMsg"></div><button class="big ghost" data-close>Cancel</button>`, { label: 'Booked table' });
  $$('[data-bk]', box).forEach(b => b.onclick = async () => {
    try { await busy(b, () => sapi('/api/ops/tabs/booking', { method: 'POST', body: { tabId: t.id, orderId: b.dataset.bk } })); close(); done(); }
    catch (e) { say($('#bkMsg', box), e.message, 'bad'); }
  });
}

// Close tab: cash or MoMo. Cash → take it, closed, receipt texted. MoMo → a prompt on their phone and
// the invoice by text; it closes by itself once paid.
// Orders the bar still has (not handed over yet). Drinks already handed over don't stop a close:
// closing counts them as delivered.
const atBarOf = t => (t.rounds || []).filter(r => ['waiting', 'preparing', 'ready', 'taken'].includes(r.status));
function atBarSheet(t, list) {
  const { box, close } = sheet(`<h2>Still at the bar</h2>
    <p class="muted" style="margin:0">Close ${esc(t.label)} once the bar hands ${list.length === 1 ? 'this order' : 'these orders'} over. An order the bar hasn’t started can be cancelled.</p>
    <div class="cards">${list.map(r => `<div class="tcard warn" style="cursor:default"><span class="row"><span class="sub">${esc(r.statusLabel || '')}</span></span>
      <span>${esc(Array.isArray(r.lines) ? r.lines.map(l => (typeof l === 'string' ? l : `${l.qty} × ${l.name}`)).join(', ') : r.lines)}</span>
      ${r.status === 'waiting' ? `<span class="btn-row"><button class="mid" data-cancel="${esc(r.id)}">Cancel this order</button></span>` : ''}</div>`).join('')}</div>
    <div id="abMsg"></div><button class="big ghost" data-close>OK</button>`, { label: 'Still at the bar' });
  $$('[data-cancel]', box).forEach(b => b.onclick = async () => {
    try { await busy(b, () => sapi('/api/ops/tabs/round-action', { method: 'POST', body: { roundId: b.dataset.cancel, action: 'cancel' } })); b.closest('.tcard').remove(); if (!$('.tcard', box)) { close(); route(); } }
    catch (e) { say($('#abMsg', box), e.message, 'bad'); }
  });
}
function closeSheet(t) {
  const b = t.bill, atBar = atBarOf(t);
  if (atBar.length) return atBarSheet(t, atBar);
  const paid = !b.balancePesewas;
  const { box, close } = sheet(`<h2>Close ${esc(t.label)}</h2><div id="csBody" style="display:grid;gap:14px">
    <div class="sale-total"><span>${!b.totalPesewas ? 'Nothing ordered' : paid ? 'Already paid' : 'To pay'}</span><b>${money(paid ? b.totalPesewas : b.balancePesewas)}</b></div>
    <div class="sfield"><label for="csPhone">Customer’s phone (gets the ${paid ? 'receipt' : 'invoice'})</label><input id="csPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="${esc(t.customerPhoneHint || '024 123 4567')}">${t.customerPhoneHint ? `<span class="hint">Empty: it goes to ${esc(t.customerPhoneHint)}.</span>` : '<span class="hint">Optional for cash. Needed for MoMo, or if they owe.</span>'}</div>
    <div id="csMsg"></div>
    ${paid ? '<button class="big" id="csDone">Close the tab</button>' : `<p class="lead" style="margin:0">How is the customer paying?</p>
    <div class="btn-row"><button class="big pay-cash" id="csCash" ${canCash ? '' : 'disabled'}><span class="pay-ico" aria-hidden="true">💵</span>Cash ${money(b.balancePesewas)}</button>${canCash && !momoDirectOff() ? `<button class="big pay-momo" id="csMomoTop"><span class="pay-ico" aria-hidden="true">📱</span>MoMo ${money(b.balancePesewas + outsideExtra('momo', b.totalPesewas))}</button>` : paystackOk(b.balancePesewas, b.totalPesewas) ? '<button class="big pay-momo" id="csMomo"><span class="pay-ico" aria-hidden="true">📱</span>MoMo prompt</button>' : ''}</div>
    <details class="fold" id="csOther"><summary>Other ways: MoMo prompt, bank, POS, customer owes</summary><div style="display:grid;gap:12px;margin-top:12px">
    ${canCash && !momoDirectOff() && paystackOk(b.balancePesewas, b.totalPesewas) ? '<button class="big ghost" id="csMomo">MoMo prompt on their phone</button>' : ''}
    ${paystackOk(b.balancePesewas, b.totalPesewas) ? '' : `<p class="muted" style="margin:0">Bills above ${money(paystackLimit())} can’t be paid by a MoMo prompt.</p>`}
    ${walletOk(b.balancePesewas, b.totalPesewas) ? `<button class="big ghost" id="csWallet">MoMo to the wallet</button><span class="hint" style="margin-top:-8px">The customer sends MoMo to the club’s wallet; a manager confirms it arrived.</span>` : ''}
    ${canCash && !momoDirectOff() ? '<button class="big ghost" id="csClub">Bank transfer or POS</button>' : ''}
    <button class="big ghost" id="csOwe">They can’t pay now: customer owes</button></div></details>
    ${canCash && !momoDirectOff() ? `<div id="csClubBox" hidden style="display:grid;gap:12px">
      <div class="seg" role="radiogroup" aria-label="How they paid"><button type="button" class="mid on" data-om="momo" role="radio" aria-checked="true">MoMo</button><button type="button" class="mid" data-om="bank" role="radio" aria-checked="false">Bank</button><button type="button" class="mid" data-om="pos" role="radio" aria-checked="false">POS</button></div>
      <div id="csPaste"></div>
      <div class="sfield"><label for="csRef" id="csRefL">MoMo transaction ID</label><input id="csRef" maxlength="40" autocomplete="off" autocapitalize="characters" placeholder="From the MoMo text"><span class="hint">Only record money you can see arrived (on the club’s MoMo phone, the bank app or the POS slip). Finance checks every reference.</span></div>
      <div class="say" id="csExtra" hidden></div>
      <button class="big okc" id="csClubGo">Got ${money(b.balancePesewas)} · close</button></div>` : ''}
    <div id="csOweBox" hidden style="display:grid;gap:12px">
      <div class="sfield"><label for="csName">Customer’s name</label><input id="csName" maxlength="60" autocomplete="off" value="${esc(t.customerName || '')}"></div>
      <div class="sfield"><label for="csNote">When will they pay? (optional)</label><input id="csNote" maxlength="200" autocomplete="off" placeholder="e.g. tomorrow by MoMo"></div>
      <span class="hint">Their phone (above) is needed: they get the invoice to pay later.</span>
      <button class="big red" id="csOweGo">Close as owed · ${money(b.balancePesewas)}</button></div>`}</div>`, { label: 'Close tab' });
  const phone = () => $('#csPhone', box)?.value.trim() || '';
  // Opened from My tables: just close the panel and refresh the list. From a tab: back to My tables.
  const backToTables = () => { if (!location.hash.startsWith('#tab/')) { close(); setTimeout(route, 0); } else returnTo('tabs'); };
  const go = async (method, btn) => {
    if (phone() && !normalizePhone(phone())) return say($('#csMsg', box), 'That phone number doesn’t look right.', 'bad');
    try {
      const r = await busy(btn, () => sapi('/api/ops/tabs/checkout', { method: 'POST', body: { tabId: t.id, method, phone: phone(), customerName: $('#csName', box)?.value.trim(), note: $('#csNote', box)?.value.trim(), momoRef: $('#csRef', box)?.value.trim() } }), method === 'momo' ? 'Sending…' : 'Closing…');
      if (r.method === 'wallet') return waitWallet(r.wallet);
      if (r.method === 'momo_club') return done(`${money(r.momoPesewas)} MoMo recorded. ${t.label} closed.`);
      if (r.method === 'debt') return done(`${t.label} closed as owed: ${money(r.owedPesewas)}. The invoice is texted to ${r.phoneHint}; the Manager sees it under what’s owed.`);
      if (r.closed) return done(`${r.cashPesewas ? `${money(r.cashPesewas)} cash taken: hand it to the bar.` : 'Paid.'} ${t.label} closed.${r.receiptSent ? ` Receipt texted to ${r.phoneHint}.` : ''}`);
      waitMomo(r);
    } catch (e) {
      if (e.code === 'at_bar' && e.data?.atBar) { close(); return atBarSheet(t, e.data.atBar); }
      say($('#csMsg', box), e.status === 0 ? 'No connection. Nothing was recorded: try again.' : e.message, 'bad');
    }
  };
  // MoMo (top) and "Bank transfer or POS" (under Other ways) open the same box: the reference, then Got · close.
  const openOther = m => {
    other = m;
    if ($('#csClubBox', box).hidden) { $('#csClubBox', box).hidden = false; $('#csPaste', box).append(pasteMomoButton(x => { if (x.ref) $('#csRef', box).value = x.ref; })); }
    $('#csOther', box).open = false; syncOther(); $('#csRef', box).focus();
  };
  $('#csClub', box) && ($('#csClub', box).onclick = () => openOther('bank'));
  $('#csMomoTop', box) && ($('#csMomoTop', box).onclick = () => openOther('momo'));
  // Paid another way: MoMo to the club, bank transfer or POS card, with its reference. Above the
  // Paystack limit, MoMo and bank carry the flat charge on top (owed to EvolveIT).
  let other = 'momo';
  function syncOther() {
    $$('[data-om]', box).forEach(x => { x.classList.toggle('on', x.dataset.om === other); x.setAttribute('aria-checked', String(x.dataset.om === other)); });
    $('#csRefL', box).textContent = { momo: 'MoMo transaction ID', bank: 'Bank transfer reference', pos: 'POS slip number' }[other];
    $('#csRef', box).placeholder = { momo: 'From the MoMo text', bank: 'From the bank app or text', pos: 'Printed on the slip' }[other];
    $('#csPaste', box).hidden = other !== 'momo';
    const extra = outsideExtra(other, b.totalPesewas);
    $('#csExtra', box).hidden = !extra;
    if (extra) $('#csExtra', box).innerHTML = `<b>The customer sends ${money(b.balancePesewas + extra)}</b>The bill ${money(b.balancePesewas)} plus the ${money(extra)} charge on bills above ${money(paystackLimit())}.`;
    $('#csClubGo', box).textContent = `Got ${money(b.balancePesewas + extra)} · close`;
  }
  $$('[data-om]', box).forEach(x => x.onclick = () => { other = x.dataset.om; syncOther(); $('#csRef', box).focus(); });
  $('#csClubGo', box) && ($('#csClubGo', box).onclick = async e => {
    const btn = e.currentTarget, ref = $('#csRef', box).value.trim();
    if (phone() && !normalizePhone(phone())) return say($('#csMsg', box), 'That phone number doesn’t look right.', 'bad');
    try {
      const r = await busy(btn, () => sapi('/api/ops/tabs/checkout', { method: 'POST', body: { tabId: t.id, method: 'paid_other', payMethod: other, phone: phone(), ...(other === 'momo' ? { momoRef: ref } : { reference: ref }) } }), 'Closing…');
      done(`${money(r.paidPesewas)} ${{ momo: 'MoMo', bank: 'bank transfer', pos: 'POS' }[other]} recorded. ${t.label} closed.${r.receiptSent ? ` Receipt texted to ${r.phoneHint}.` : ''}`);
    } catch (err) {
      if (err.code === 'at_bar' && err.data?.atBar) { close(); return atBarSheet(t, err.data.atBar); }
      say($('#csMsg', box), err.status === 0 ? 'No connection. Nothing was recorded: try again.' : err.message, 'bad');
    }
  });
  $('#csWallet', box) && ($('#csWallet', box).onclick = e => go('wallet', e.currentTarget));
  // MoMo to the wallet: show the customer what to send, then wait for a manager to confirm it.
  // Nothing is handed over on a screenshot: the tab closes only when the manager confirms.
  async function waitWallet(w) {
    const qrText = walletQr(w.duePesewas);
    $('#csBody', box).innerHTML = `<div class="result warn" role="status" style="text-align:left"><h1 class="display">Send ${money(w.duePesewas)}</h1>
      ${qrText ? `<p style="margin:0"><b>Show this to the customer:</b> they scan it with their MoMo app, check ${money(w.duePesewas)} and enter their PIN.</p><div class="qrbox" id="wQr" style="max-width:300px;margin:8px auto"></div><p class="muted" style="margin:0">Can’t scan? Ask them to send <b>${money(w.duePesewas)}</b> by MoMo to:</p>` : `<p style="margin:0">Ask the customer to send <b>${money(w.duePesewas)}</b> by MoMo to:</p>`}
      <div class="pickup" style="font-size:34px;letter-spacing:2px">${esc(w.wallet.number.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3'))}</div>
      <p style="margin:0"><b>${esc(w.wallet.name)}</b><br>Reference: <b style="font-size:22px">${esc(w.code)}</b></p>
      <p class="muted" style="margin:0">${w.phoneHint ? ` Also texted to ${esc(w.phoneHint)}.` : ''} <b>Don’t accept a screenshot.</b> The tab closes by itself when the money arrives (or the Manager / Human manager confirms it).</p>
      <p class="muted" style="margin:0" id="wWait">Waiting for the money to arrive…</p></div>
      <div class="sfield"><label for="wTx">Customer’s MoMo transaction ID <small>(optional)</small></label><input id="wTx" autocomplete="off" autocapitalize="characters" placeholder="From their payment message"><button class="mid" id="wTxGo" type="button" style="margin-top:8px">Save the ID</button><div id="wTxMsg"></div></div>
      <button class="big ghost" id="wLater">Back to my tables (it closes when confirmed)</button><button class="mid" id="wCancel">They’ll pay another way</button>`;
    if (qrText) qrSvg(qrText).then(svg => { const el = $('#wQr', box); if (el) el.innerHTML = svg; }).catch(() => {});
    $('#wTxGo', box).onclick = async () => {
      try {
        const r = await busy($('#wTxGo', box), () => sapi('/api/ops/wallet/claim', { method: 'POST', body: { id: w.id, txId: $('#wTx', box).value } }), 'Saving…');
        say($('#wTxMsg', box), r.confirmed ? 'Matched: the payment is confirmed.' : 'Saved. It confirms when the MoMo message reaches the club’s phone.', 'good');
      } catch (e) { say($('#wTxMsg', box), e.message, 'bad'); }
    };
    $('#wLater', box).onclick = backToTables;
    $('#wCancel', box).onclick = async () => { try { await sapi('/api/ops/wallet/cancel', { method: 'POST', body: { id: w.id, reason: 'Customer paying another way' } }); close(); setTimeout(route, 0); } catch (e) { say($('#wWait', box), e.message, 'bad'); } };
    const until = Date.now() + 30 * 60e3;
    while (box.isConnected && Date.now() < until) {
      await new Promise(res => setTimeout(res, 4000));
      if (!box.isConnected) return;
      try {
        const { payment: p } = await sapi(`/api/ops/wallet/one?id=${encodeURIComponent(w.id)}`);
        if (p.status === 'confirmed') return done(`MoMo confirmed: ${money(p.receivedPesewas)} arrived (ID ${p.momoRef}).${p.changePesewas ? ` Give back ${money(p.changePesewas)} change.` : ''} ${t.label} closed.`);
        if (p.status === 'cancelled') { $('#wWait', box).textContent = 'Cancelled: it didn’t arrive. Take the payment another way.'; return; }
      } catch { /* weak signal: keep checking */ }
    }
  }
  $('#csDone', box) && ($('#csDone', box).onclick = e => go('cash', e.currentTarget));
  // One tap: the button already says the amount (simplification, Dec 2026).
  $('#csCash', box) && ($('#csCash', box).onclick = e => go('cash', e.currentTarget));
  $('#csMomo', box) && ($('#csMomo', box).onclick = e => go('momo', e.currentTarget));
  $('#csOwe', box) && ($('#csOwe', box).onclick = () => { $('#csOweBox', box).hidden = false; $('#csOther', box).open = false; $('#csName', box).focus(); });
  $('#csOweGo', box) && ($('#csOweGo', box).onclick = e => go('debt', e.currentTarget));
  function done(text) {
    $('#csBody', box).innerHTML = `<div class="result ok" role="alert"><h1 class="display">Tab closed</h1><p style="margin:0">${esc(text)}</p></div><button class="big" id="csBack">Back to my tables</button>`;
    navigator.vibrate?.(80);
    $('#csBack', box).onclick = backToTables; // closes the panel too
  }
  async function waitMomo(r) {
    $('#csBody', box).innerHTML = `<div class="result warn" role="status"><h1 class="display">${r.otp ? 'Customer enters a code' : r.prompt ? 'Approve on your phone' : 'Pay from the text'}</h1><p style="margin:0">${esc(r.message)}</p>
      <div class="qr-big" id="csQr"></div><p class="muted" style="margin:0" id="csWait">Waiting for the payment… The tab closes by itself once paid.</p></div>
      <button class="big ghost" id="csLater">Back to my tables (it closes when paid)</button>`;
    $('#csQr', box).innerHTML = await qrSvg(r.billUrl).catch(() => '');
    $('#csLater', box).onclick = backToTables;
    const until = Date.now() + 10 * 60e3;
    while (box.isConnected && Date.now() < until) {
      await new Promise(res => setTimeout(res, 3000));
      if (!box.isConnected) return;
      try {
        const s = r.reference ? await sapi(`/api/ops/tabs/charge?ref=${encodeURIComponent(r.reference)}`) : { tabStatus: (await sapi(`/api/ops/tab?id=${encodeURIComponent(t.id)}`)).tab.status };
        if (s.tabStatus === 'closed') return done(`Paid by MoMo (${money(r.amountPesewas)}). ${t.label} closed.`);
        if (s.status === 'failed') { r.reference = ''; $('#csWait', box).textContent = 'The prompt wasn’t approved. They can still pay from the invoice text or this QR.'; }
      } catch { /* weak signal: keep checking */ }
    }
  }
}

const roundCard = r => {
  const back = r.lines.some(l => l.returnPending);
  const took = `<button class="mid" data-r="${esc(r.id)}" data-act="took">I took them from the bar</button>`;
  // The waiter confirms once that they got the drinks from the bar. After that, a drink the customer
  // didn't take can go back to the bar, or be recorded as broken.
  const got = `<button class="mid okc" data-r="${esc(r.id)}" data-act="delivered">I got them ✓</button>`;
  const after = `<button class="mid" data-r="${esc(r.id)}" data-act="return">Return or swap</button><button class="sbtn" data-r="${esc(r.id)}" data-act="broken">Broken</button>`;
  const open = r.lines.some(l => l.qty - l.returnedQty - l.brokenQty - l.compQty - l.returnPending > 0);
  const acts = r.status === 'waiting' ? `<button class="mid" data-r="${esc(r.id)}" data-act="cancel">Cancel</button>${took}`
    : ['preparing', 'ready'].includes(r.status) ? took
    : ['handed', 'received'].includes(r.status) ? got
      : r.status === 'delivered' && open ? after
        : '';
  return `<div class="tcard ${['delivered', 'cancelled'].includes(r.status) ? 'done' : ['handed', 'received'].includes(r.status) ? 'warn' : ''}" style="cursor:default">
    <span class="row"><span class="sub">${when(r.createdAt)}${r.handedByName ? ` · from ${esc(r.handedByName)}` : ''}</span>${st(r.status, r.statusLabel)}</span>
    <span>${r.lines.map(l => `<b>${l.qty} ×</b> ${esc(l.name)}${l.returnedQty ? ` <small class="muted">(${l.returnedQty} sent back)</small>` : ''}${l.brokenQty ? ` <small class="muted">(${l.brokenQty} broken)</small>` : ''}${l.compQty ? ` <small class="muted">(${l.compQty} free)</small>` : ''}`).join('<br>')}</span>
    ${back ? '<span class="sub">Waiting for the bar to take drinks back.</span>' : ''}${r.cancelReason ? `<span class="sub">${esc(r.cancelReason)}</span>` : ''}
    ${acts ? `<span class="btn-row">${acts}</span>` : ''}</div>`;
};
async function roundAct(rid, action, t) {
  const r = t.rounds.find(x => x.id === rid);
  if (action === 'return' || action === 'broken') return pickLine(r, action);
  if (action === 'cancel' && !confirm('Cancel this order? The bar hasn’t started it.')) return;
  try { await sapi('/api/ops/tabs/round-action', { method: 'POST', body: { roundId: rid, action } }); route(); }
  catch (e) { say($('#msg'), e.message, 'bad'); }
}
function pickLine(r, action) {
  const lines = r.lines.filter(l => l.qty - l.returnedQty - l.brokenQty - l.compQty - l.returnPending > 0);
  const { box, close } = sheet(`<h2>${action === 'return' ? 'Return or swap' : 'Record broken'}</h2>
    <p class="muted" style="margin:0">${action === 'return' ? 'The customer doesn’t want it, or wants something else. It comes off the bill when the bar has it back.' : 'Drinks that broke or spilled. They come off the bill and show in your report.'}</p>
    <div class="sfield"><label for="plLine">Drink</label><select id="plLine">${lines.map(l => `<option value="${esc(l.lineId)}">${esc(l.name)} (up to ${l.qty - l.returnedQty - l.brokenQty - l.compQty - l.returnPending})</option>`).join('')}</select></div>
    <div class="sfield"><label for="plQty">How many</label><input id="plQty" inputmode="numeric" value="1"></div>
    ${action === 'broken' ? '<div class="sfield"><label for="plNote">What happened (optional)</label><input id="plNote" maxlength="120"></div>' : ''}
    <div id="plMsg"></div>
    ${action === 'return' ? '<button class="big" id="plSwap">Swap: return it and pick the new drink</button><button class="big ghost" id="plGo">Just return it</button>' : '<button class="big" id="plGo">Save</button>'}<button class="big ghost" data-close>Cancel</button>`, { label: action === 'return' ? 'Return or swap' : 'Broken' });
  const send = btn => busy(btn, () => sapi('/api/ops/tabs/round-action', { method: 'POST', body: { roundId: r.id, action, lineId: $('#plLine', box).value, qty: Number($('#plQty', box).value), note: $('#plNote', box)?.value } }));
  $('#plGo', box).onclick = async e => { try { await send(e.currentTarget); close(); route(); } catch (er) { say($('#plMsg', box), er.message, 'bad'); } };
  // Swap: the drink goes back (off the bill once the bar has it) and the new one goes to the bar.
  $('#plSwap', box) && ($('#plSwap', box).onclick = async e => {
    try { await send(e.currentTarget); sessionStorage.setItem('waiter-swap', r.tabId); location.hash = `add/${r.tabId}`; close(); }
    catch (er) { say($('#plMsg', box), er.message, 'bad'); }
  });
}

async function showBill(t) {
  const { box } = sheet(`<h2>${esc(t.label)}: ${money(t.bill.balancePesewas)} to pay</h2>
    <p class="muted" style="margin:0">The customer scans this with their phone camera, sees every drink and pays on their phone: Paystack, or above GHS 2,000 MoMo to the wallet. The tab closes by itself once paid.</p>
    <div class="qrbox" id="sbQr"></div>
    <div class="btn-row"><button class="mid" id="sbShare">Send the link</button><button class="mid" id="sbCopy">Copy link</button></div>
    <div class="sfield"><label for="sbPhone">Or text it to their phone</label><input id="sbPhone" type="tel" inputmode="tel" placeholder="024 123 4567"></div>
    <button class="mid red" id="sbText">Text the bill</button><div id="sbMsg"></div><button class="big ghost" data-close>Done</button>`, { label: 'The bill' });
  $('#sbQr', box).innerHTML = await qrSvg(t.billUrl).catch(() => '');
  $('#sbCopy', box).onclick = async () => { try { await navigator.clipboard.writeText(t.billUrl); $('#sbCopy', box).textContent = 'Copied'; } catch { prompt('Copy this link:', t.billUrl); } };
  $('#sbShare', box).onclick = async () => { if (navigator.share) { try { await navigator.share({ title: `Memories ${t.label}`, text: `Your Memories bill: ${money(t.bill.balancePesewas)}`, url: t.billUrl }); } catch { /* closed */ } } else $('#sbCopy', box).click(); };
  $('#sbText', box).onclick = async () => {
    try { const r = await busy($('#sbText', box), () => sapi('/api/ops/tabs/text-bill', { method: 'POST', body: { tabId: t.id, phone: $('#sbPhone', box).value } }), 'Sending…'); say($('#sbMsg', box), r.sent ? `Texted to ${r.phoneHint}.` : 'The text didn’t send. Show the QR instead.', r.sent ? 'good' : 'bad'); }
    catch (e) { say($('#sbMsg', box), e.message, 'bad'); }
  };
}

// The invoice by text: to the phone on the table (or one typed now). Lists every drink and the total.
function sendInvoice(t) {
  const { box, close } = sheet(`<h2>Send invoice · ${esc(t.label)}</h2>
    <p class="muted" style="margin:0">A text with every drink, the total, and a link to pay with MoMo or card.</p>
    <div class="sfield"><label for="ivPhone">Customer’s phone</label><input id="ivPhone" type="tel" inputmode="tel" placeholder="${esc(t.customerPhoneHint || '024 123 4567')}"><span class="hint">${t.customerPhoneHint ? `Leave empty to use ${esc(t.customerPhoneHint)}.` : 'Ghana number.'}</span></div>
    <div id="ivMsg"></div><button class="big" id="ivGo">Send invoice</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Send invoice' });
  $('#ivGo', box).onclick = async () => {
    const phone = $('#ivPhone', box).value.trim();
    if (phone && !normalizePhone(phone)) return say($('#ivMsg', box), 'That phone number doesn’t look right.', 'bad');
    if (!phone && !t.customerPhoneHint) return say($('#ivMsg', box), 'Enter the customer’s phone number.', 'bad');
    try {
      const r = await busy($('#ivGo', box), () => sapi('/api/ops/tabs/text-bill', { method: 'POST', body: { tabId: t.id, phone } }), 'Sending…');
      if (!r.sent) return say($('#ivMsg', box), 'The text didn’t send. Use “Show bill (QR)” instead.', 'bad');
      close(); say($('#msg'), `Invoice texted to ${r.phoneHint}.`);
    } catch (e) { say($('#ivMsg', box), e.message, 'bad'); }
  };
}

// "Customer paid": cash (into your cash bag) or MoMo sent to the club's number (with its ID).
function takePayment(t) {
  const { box, close } = sheet(`<h2>Customer paid · ${esc(t.label)}</h2>
    <div class="seg" role="radiogroup" aria-label="How they paid"><button type="button" class="mid on" data-m="cash" role="radio" aria-checked="true">Cash</button>${momoDirectOff() ? '' : '<button type="button" class="mid" data-m="momo" role="radio" aria-checked="false">MoMo</button><button type="button" class="mid" data-m="bank" role="radio" aria-checked="false">Bank</button><button type="button" class="mid" data-m="pos" role="radio" aria-checked="false">POS</button>'}</div>
    ${moneyField('tcAmt', 'Amount paid (GHS)', (t.bill.balancePesewas / 100).toString(), `Still to pay: ${money(t.bill.balancePesewas)}.`)}
    <div id="tcMomo" hidden>
      <div id="tcPaste"></div>
      <div class="sfield"><label for="tcRef">MoMo transaction ID</label><input id="tcRef" maxlength="40" autocomplete="off" autocapitalize="characters" placeholder="From the MoMo text, e.g. 51234567890"><span class="hint">Check the customer’s MoMo text, or the club’s MoMo phone.</span></div>
      <div class="sfield"><label for="tcFrom">Paid from number (optional)</label><input id="tcFrom" type="tel" inputmode="tel" placeholder="024 123 4567"></div>
    </div>
    <div class="sfield" id="tcOther" hidden><label for="tcRef2" id="tcRef2L">Reference</label><input id="tcRef2" maxlength="40" autocomplete="off" autocapitalize="characters"><span class="hint">Only record money you can see arrived. Finance checks every reference.</span></div>
    <p class="muted" id="tcHint" style="margin:0">Give change from the cash. Cash you take goes in your report.</p>
    <div id="tcTip"></div>
    <div id="tcMsg"></div><button class="big" id="tcGo">Record cash</button><button class="big ghost" data-close>Cancel</button>`, { label: 'Customer paid' });
  let method = 'cash';
  const tb = tipBox($('#tcTip', box), sapi, t.waiterUid || user.uid);
  // Smart paste: the ID, the amount and the number, out of the MoMo text (checked, not retyped).
  $('#tcPaste', box).append(pasteMomoButton(m => { if (m.ref) $('#tcRef', box).value = m.ref; if (m.amountPesewas && m.amountPesewas <= t.bill.balancePesewas) $('#tcAmt', box).value = String(m.amountPesewas / 100); if (m.phone) $('#tcFrom', box).value = m.phone; }));
  $$('[data-m]', box).forEach(b => b.onclick = () => {
    method = b.dataset.m; tb.method(method);
    $$('[data-m]', box).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    $('#tcMomo', box).hidden = method !== 'momo';
    $('#tcOther', box).hidden = !['bank', 'pos'].includes(method);
    $('#tcRef2L', box).textContent = method === 'pos' ? 'POS slip number' : 'Bank transfer reference';
    const extra = outsideExtra(method, t.bill.totalPesewas);
    $('#tcHint', box).textContent = method === 'cash' ? 'Give change from the cash. Cash you take goes in your report.' : `Only record money you can see arrived. Finance checks every reference.${extra ? ` Above ${money(paystackLimit())} the customer also sends the ${money(extra)} charge (once per bill).` : ''}`;
    $('#tcGo', box).textContent = { momo: 'Record MoMo', bank: 'Record bank transfer', pos: 'Record POS' }[method] || 'Record cash';
    if (method === 'momo') $('#tcRef', box).focus(); else if (method !== 'cash') $('#tcRef2', box).focus();
  });
  $('#tcGo', box).onclick = async () => {
    try {
      const body = { tabId: t.id, method, amountPesewas: ghsIn($('#tcAmt', box).value), ...tb.value() };
      if (method === 'momo') Object.assign(body, { momoRef: $('#tcRef', box).value, momoFrom: $('#tcFrom', box).value.trim() || undefined });
      if (['bank', 'pos'].includes(method)) body.reference = $('#tcRef2', box).value.trim();
      const r = await busy($('#tcGo', box), () => sapi('/api/ops/tabs/pay', { method: 'POST', body }));
      const what = `${{ momo: 'MoMo recorded.', bank: 'Bank transfer recorded.', pos: 'POS payment recorded.' }[method] || 'Cash recorded.'}${tipSaid(r)}`;
      close(); if (r.closed) returnTo('tabs'); else route(); setTimeout(() => say($('#msg'), r.balancePesewas ? `${what} ${money(r.balancePesewas)} still to pay.` : r.closed ? `${what} Paid in full: ${t.label} is closed.` : `${what} The table is paid; it closes once the bar hands over the last drinks.`), 50);
    } catch (e) { say($('#tcMsg', box), e.message, 'bad'); }
  };
}

function askManager(t) {
  const lines = t.rounds.filter(r => r.status !== 'cancelled').flatMap(r => r.lines.map(l => ({ ...l, roundId: r.id })));
  // Only discounts (the Manager approves). No free drinks or write-offs at Memories; a customer who
  // can't pay is closed as "customer owes" from Close tab.
  const { box, close } = sheet(`<h2>Ask for a discount</h2><p class="muted" style="margin:0">The Manager approves it on their phone. Nothing changes until they do. A customer who can’t pay: Close tab → “customer owes”.</p>
    <input type="hidden" id="amKind" value="discount"><div id="amComp" hidden></div>
    <div id="amDisc">${moneyField('amAmt', 'Amount off (GHS)')}</div>
    <div class="sfield"><label for="amWhy">Why</label><input id="amWhy" maxlength="200" placeholder="e.g. birthday, drink was wrong"></div>
    <div id="amMsg"></div><button class="big" id="amGo">Send to manager</button><button class="big ghost" data-close>Cancel</button>`);
  const sync = () => { const k = $('#amKind', box).value; $('#amComp', box).hidden = k !== 'comp'; $('#amDisc', box).hidden = k !== 'discount'; };
  $('#amKind', box).onchange = sync; sync();
  $('#amGo', box).onclick = async () => {
    const kind = $('#amKind', box).value, [roundId, lineId] = ($('#amLine', box)?.value || '|').split('|');
    try { const r = await busy($('#amGo', box), () => sapi('/api/ops/approvals/request', { method: 'POST', body: { kind, tabId: t.id, roundId, lineId, qty: Number($('#amQty', box).value), amountPesewas: ghsIn($('#amAmt', box)?.value || ''), reason: $('#amWhy', box).value } }), 'Sending…'); close(); say($('#msg'), r.message || 'Sent to the manager.'); }
    catch (e) { say($('#amMsg', box), e.message, 'bad'); }
  };
}

// ── Take an order: new (drinks + table + phone on one screen) or more drinks for a table ──
async function takeOrder(tabId = '') {
  app.innerHTML = '<div class="loading">Loading the menu…</div>';
  let t = null, d, booked = [];
  try {
    if (tabId) t = (await sapi(`/api/ops/tab?id=${encodeURIComponent(tabId)}`)).tab;
    const stations = (await sapi('/api/ops/products')).stations;
    let stationId = t?.stationId || sessionStorage.getItem('waiter-bar') || stations[0]?.id || '';
    if (!stations.some(x => x.id === stationId)) stationId = stations[0]?.id || '';
    d = { stations, stationId, products: (await sapi(`/api/ops/products?stationId=${encodeURIComponent(stationId)}`)).products };
    if (!t) booked = (await sapi('/api/ops/tables').catch(() => ({ tables: [] }))).tables.filter(x => x.arrived && !x.tabNumber).map(x => ({ label: x.tableNumber || x.firstName, orderId: x.orderId, what: `${x.code} · ${x.packageName}` })).filter(x => x.label);
  } catch (e) { return fail(e); }
  // The table and the customer's phone: typed once, kept while drinks are added.
  const top = document.createElement('div'); top.className = 'order-top';
  top.innerHTML = t ? `<p class="lead" style="margin:0">${esc(t.table === 'Walk-in' ? 'No table' : `Table ${t.table}`)}${t.customerPhoneHint ? ` · invoice to ${esc(t.customerPhoneHint)}` : ''}</p>${t.customerPhoneHint ? '' : '<div class="sfield"><label for="odPhone">Customer’s phone, for the invoice (optional)</label><input id="odPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="024 123 4567"></div>'}`
    : `<div class="sfield"><label for="odTable">Table (leave empty if standing)</label><input id="odTable" maxlength="30" autocomplete="off" placeholder="e.g. 5, VIP 2"></div>
    ${booked.length ? `<div class="chips" aria-label="Booked tables here tonight">${booked.map(b => `<button type="button" data-t="${esc(b.label)}" data-o="${esc(b.orderId)}" title="${esc(b.what)}">${esc(b.label)}</button>`).join('')}</div><span class="hint" id="odBk">A booked table? Tap it: its price is the minimum spend, and what it paid at the gate counts towards the drinks.</span>` : ''}
    <div class="sfield"><label for="odPhone">Customer’s phone, for the invoice (optional)</label><input id="odPhone" type="tel" inputmode="tel" autocomplete="off" placeholder="024 123 4567"><span class="hint">The invoice goes to it when you close the tab.</span></div>
    ${d.stations.length > 1 ? `<div class="sfield"><label for="odBar">Which bar makes the drinks?</label><select id="odBar">${d.stations.map(x => `<option value="${esc(x.id)}" ${x.id === d.stationId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>` : ''}
    <details class="fold"><summary>Someone brought this table? (commission)</summary>
      <div class="sfield"><label for="odBy">Their name</label><input id="odBy" maxlength="60" autocomplete="off"></div>
      <div class="sfield"><label for="odByPh">Their phone</label><input id="odByPh" type="tel" inputmode="tel" placeholder="024 123 4567"></div></details>`;
  let bookingId = '';
  $$('[data-t]', top).forEach(b => b.onclick = () => {
    $('#odTable', top).value = b.dataset.t; bookingId = b.dataset.o || '';
    $$('[data-t]', top).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    const bk = booked.find(x => x.orderId === bookingId); if (bk && $('#odBk', top)) $('#odBk', top).textContent = `Linked to the booking ${bk.what}.`;
  });
  $('#odTable', top) && $('#odTable', top).addEventListener('input', () => { if (bookingId) { bookingId = ''; $$('[data-t]', top).forEach(x => x.setAttribute('aria-pressed', 'false')); } });
  $('#odBar', top) && ($('#odBar', top).onchange = e => { sessionStorage.setItem('waiter-bar', e.target.value); takeOrder(); });
  const v = s => $(s, top)?.value.trim() || '';
  drinkPicker(app, d.products, {
    title: sessionStorage.getItem('waiter-swap') === tabId && tabId ? `Swap · pick the new drink · ${t.label}` : t ? `More drinks · ${t.label}` : 'New tab', topEl: top, button: n => `Send order · ${n}`,
    onBack: () => returnTo(t ? `tab/${t.id}` : 'tabs'),
    onSend: async lines => {
      sessionStorage.removeItem('waiter-swap');
      const phone = v('#odPhone');
      if (phone && !normalizePhone(phone)) throw new Error('That phone number doesn’t look right. Fix it, or leave it empty.');
      const r = await sapi('/api/ops/tabs/order', { method: 'POST', body: { tabId: t?.id, table: v('#odTable'), bookingId: t ? undefined : bookingId || undefined, stationId: v('#odBar') || d.stationId, customerPhone: phone, broughtByName: v('#odBy'), broughtByPhone: v('#odByPh'), lines } });
      // Back to My tables: free to take the next order. The tab is one tap away to add or close.
      sessionStorage.setItem('waiter-flash', `Sent to the bar: Tab ${r.number}${t?.table && t.table !== 'Walk-in' ? ` · table ${t.table}` : v('#odTable') ? ` · table ${v('#odTable')}` : ''}. Collect it when it’s ready.`);
      returnTo('tabs');
    },
  });
}

// ── Quick sale: pick drinks → paid → the bar makes it → "I got them" ──
async function quickSale(stationId) {
  app.innerHTML = '<div class="loading">Loading the menu…</div>';
  let d;
  try {
    const stations = (await sapi('/api/ops/products')).stations;
    stationId ||= sessionStorage.getItem('waiter-bar') || stations[0]?.id || '';
    if (!stations.some(x => x.id === stationId)) stationId = stations[0]?.id || '';
    d = await sapi(`/api/ops/products?stationId=${encodeURIComponent(stationId)}`);
  } catch (e) { return fail(e); }
  const pickBar = d.stations.length > 1 ? `<div class="sfield"><label for="qsBar">Which bar makes the drinks?</label><select id="qsBar">${d.stations.map(x => `<option value="${esc(x.id)}" ${x.id === stationId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>` : '';
  drinkPicker(app, d.products, {
    title: 'Quick sale', top: pickBar, button: n => `Customer pays · ${n}`, onBack: () => returnTo('tabs'),
    onSend: async (lines, total) => {
      paySheet(total, async pay => {
        const r = await sapi('/api/ops/quick-sale', { method: 'POST', body: { lines, stationId, ...pay } });
        sessionStorage.setItem('waiter-flash', `${pay.method === 'momo' ? 'MoMo' : 'Cash'} ${money(total)} recorded.${tipSaid(r)} Collect the drinks at the bar: it closes when the bar hands them over.`);
        returnTo('tabs');
      }, { title: 'Quick sale', sapi, tipFor: user.uid, alt: [{
        label: paystackOk(total) ? 'Paystack (customer pays on their phone)' : `MoMo to the wallet (above ${money(paystackLimit())})`,
        run: async close => {
          const o = await sapi('/api/ops/tabs/order', { method: 'POST', body: { lines, stationId } });
          const t = (await sapi(`/api/ops/tab?id=${encodeURIComponent(o.tabId)}`)).tab;
          close();
          sessionStorage.setItem('waiter-flash', 'Sent to the bar. It closes by itself once the customer has paid.');
          showBill(t); // the bill page offers Paystack, or above GHS 2,000 MoMo to the wallet
        },
      }] });
    },
  });
  $('#qsBar') && ($('#qsBar').onchange = e => { sessionStorage.setItem('waiter-bar', e.target.value); quickSale(e.target.value); });
}

// ── Bookings tonight ──
async function bookings() {
  app.innerHTML = '<h1>Bookings tonight</h1><p class="lead">Tables reserved online. The table’s price is its minimum spend: the drinks they picked count towards it. Tick when served.</p><div id="msg"></div><div class="cards" id="list"><div class="loading">Loading…</div></div><h2>Coming up</h2><div id="soon"></div>';
  stop = every(30000, async alive => {
    const { tables, upcoming } = await sapi('/api/ops/tables');
    if (!alive()) return;
    $('#list').innerHTML = tables.map(t => `<div class="tcard ${t.bottlesServed ? 'done' : t.arrived ? 'warn' : ''}" style="cursor:default">
      <span class="row"><span class="t">${esc(t.tableNumber ? `Table ${t.tableNumber}` : t.packageName)}</span><span class="sub">${t.arrived ? `Arrived ${when(t.arrivedAt)}` : 'Not here yet'}</span></span>
      <span class="sub">${esc(t.name)} · ${esc(t.packageName)}${t.capacity ? ` · up to ${t.capacity}` : ''}</span>
      ${t.holdLine ? `<span class="sub">${esc(t.holdLine)}</span>` : ''}
      ${t.bottles.length ? `<span>${t.bottles.map(b => `<b>${b.quantity} ×</b> ${esc(b.name)}`).join('<br>')}</span>` : '<span class="sub">No bottles booked.</span>'}
      ${tableSpend(t) ? `<span class="sub">${tableSpend(t)}</span>` : ''}
      ${t.bottles.length ? `<button class="mid ${t.bottlesServed ? '' : 'okc'}" data-served="${esc(t.orderId)}" data-v="${t.bottlesServed ? '0' : '1'}">${t.bottlesServed ? 'Served ✓ (undo)' : 'Bottles served'}</button>` : ''}</div>`).join('') || '<div class="empty-box"><b>No bookings tonight</b></div>';
    $('#soon').innerHTML = upcomingBookings(upcoming);
    $$('[data-served]').forEach(b => b.onclick = async () => { try { await sapi('/api/ops/tables', { method: 'POST', body: { orderId: b.dataset.served, bottlesServed: b.dataset.v === '1' } }); route(); } catch (e) { say($('#msg'), e.message, 'bad'); } });
  });
}

// ── My report: it's my tabs (each closed paid or owed) and my cash, handed to the bar ──
async function report() {
  app.innerHTML = '<div class="loading">Loading…</div>';
  let d, tabs, cs;
  try { [d, { tabs }, cs] = await Promise.all([sapi('/api/ops/my-report'), sapi('/api/ops/tabs'), canCash ? sapi('/api/ops/cash').catch(() => ({ session: null })) : { session: null }]); } catch (e) { return fail(e); }
  const f = d.figures, s = cs.session;
  const open = tabs.filter(t => t.status === 'open'), owed = tabs.filter(t => t.status === 'owed');
  const withMe = s ? (s.status === 'open' ? s.expectedPesewas : 0) : 0;
  app.innerHTML = `<h1>My report</h1><p class="lead">Every tab paid or owed, and the cash handed to the bar. That’s it.</p>
    <div class="hero-row"><div class="hero ${withMe ? '' : 'good'}"><span>Cash with me</span><b>${money(withMe)}</b></div><div class="hero ${owed.length ? 'bad' : 'good'}"><span>Owed by customers</span><b>${money(owed.reduce((n, t) => n + t.bill.balancePesewas, 0))}</b></div></div>
    ${open.length ? `<div class="say warn"><b>${open.length} tab${open.length > 1 ? 's' : ''} still open</b>Close each one: paid (cash or MoMo) or owed. <a href="#tabs">My tables</a></div>` : '<div class="say good"><b>All my tabs are closed</b></div>'}
    ${owed.length ? `<div class="group-h">Owed</div><div class="lines-list">${owed.map(t => `<div class="ln"><span>${esc(t.label)} · ${esc(t.customerName || '')}</span><span>${money(t.bill.balancePesewas)}</span></div>`).join('')}</div>` : ''}
    <h2>Hand my cash to the bar</h2><div id="toBar"></div>
    <details class="fold"><summary>More details</summary><div class="nums">
      <div><span>I sold</span><b>${money(f.salesPesewas)}</b></div><div class="good"><span>Cash I took</span><b>${money(f.cashCollectedPesewas)}</b></div><div class="good"><span>MoMo</span><b>${money(f.momoRecordedPesewas)}</b></div>
      <div><span>Orders taken</span><b>${f.ordersTaken}</b></div><div><span>Drinks from the bar</span><b>${f.receivedQty}</b></div><div class="${f.withYouQty ? 'bad' : 'good'}"><span>With me, not delivered</span><b>${f.withYouQty}</b></div>
      <div><span>Sent back to the bar</span><b>${f.returnedQty}</b></div><div class="${f.brokenQty ? 'warn' : ''}"><span>Broken</span><b>${f.brokenQty}</b></div><div><span>My tips tonight</span><b>${money(f.tipsPesewas || 0)}</b><small class="muted">Yours: not in the cash to hand in</small></div></div></details>`;
  const el = $('#toBar');
  if (!s || (!s.expectedPesewas && s.status === 'open')) { el.innerHTML = '<p class="muted" style="margin:0">No cash taken tonight.</p>'; return; }
  if (s.status !== 'open') { el.innerHTML = s.receivedAt ? `<div class="say good"><b>${esc(s.receivedByName)} received ${money(s.receivedPesewas)}</b>${s.receivedNote ? esc(s.receivedNote) : 'Done for tonight.'}</div>` : `<div class="say warn"><b>Handed over: ${money(s.countedPesewas)}</b>Waiting for the bar to confirm they got it.</div>`; return; }
  el.innerHTML = `${moneyField('hbAmt', 'Cash I’m handing over (GHS)', String(s.expectedPesewas / 100), `The system says ${money(s.expectedPesewas)}.`)}
    <div class="sfield" id="hbWhyBox" hidden><label for="hbWhy">Why is it different?</label><input id="hbWhy" maxlength="400"></div>
    <div id="hbMsg"></div><button class="big" id="hbGo">Hand ${money(s.expectedPesewas)} to the bar</button>`;
  $('#hbAmt').oninput = () => { const v = ghsIn($('#hbAmt').value); $('#hbGo').textContent = `Hand ${money(Number.isFinite(v) ? v : 0)} to the bar`; $('#hbWhyBox').hidden = v === s.expectedPesewas; };
  $('#hbGo').onclick = async () => {
    const v = ghsIn($('#hbAmt').value);
    if (!Number.isFinite(v) || $('#hbAmt').value === '') return say($('#hbMsg'), 'Enter the cash you’re handing over.', 'bad');
    try { await busy($('#hbGo'), () => sapi('/api/ops/cash/close', { method: 'POST', body: { countedPesewas: v, explanation: $('#hbWhy').value } })); report(); }
    catch (e) { $('#hbWhyBox').hidden = false; say($('#hbMsg'), e.message, 'bad'); $('#hbWhy').focus(); }
  };
}

route();
