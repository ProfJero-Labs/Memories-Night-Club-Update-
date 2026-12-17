// Outside organisers: every entry for their night (paid or not) and what they earn under their deal
// (100% of the ticket proceeds at 150 tickets sold through the system, otherwise 90%; tickets they
// sold outside the system owe the club its 10%). Shown on the organiser's My nights, the door's
// Counts, and finance's Organisers screen. The figures come from the Worker (entries.js).
import { $, $$, esc, money, shortDate } from '../app.js';
// Every entry for the night, paid or not (the same table the organiser and finance see).
export function entriesTable(e) {
  const r = e.byReason || {}, row = (label, kind, n) => `<div><span>${label}<small>${kind}</small></span><span>${n}</span></div>`;
  return `<div><p class="kv-h">Every entry, paid or not</p><div class="kv">
    ${row('Ticket bought online', 'Paid', e.paidOnline)}
    ${row('Ticket bought at the door', 'Paid', e.paidGate)}
    ${row('Ticket sold outside the system', 'Paid, not through the platform', e.paidOutside)}
    ${row('Comp (free ticket)', 'Free', e.comps)}
    ${row('Guest list', 'Free', r.guestlist || 0)}
    ${row('Organiser’s guest', 'Free', r.guest || 0)}
    ${row('Artist, DJ or crew', 'Free', r.crew || 0)}
    ${r.other ? row('Other', 'Free', r.other) : ''}
    <div class="kv-total"><span>Everyone in</span><span>${e.total}</span></div>
    ${row('Tables arrived', 'Bookings, paid', `${e.tablesArrived} / ${e.tablesBooked}`)}
    ${e.members ? row('Members and staff', 'Not counted above', e.members) : ''}
  </div></div>`;
}

// What the organiser earns on one night.
export function earningsCard(x, { forClub = false } = {}) {
  if (!x) return '';
  const W = forClub ? { title: 'What the organiser earns', share: 'Organiser’s share', earn: 'Organiser earns', paid: 'Paid to them so far', owe: 'They owe the club', sold: 'Tickets they sold outside the system' } : { title: 'Your earnings', share: 'Your share', earn: 'You earn', paid: 'Paid to you so far', owe: 'You owe the club', sold: 'Tickets you sold outside the system' };
  const pct = Math.min(100, Math.round(x.ticketsSold / Math.max(1, x.target) * 100));
  const line = (label, value, strong = false) => `<div${strong ? ' class="kv-total"' : ''}><span>${label}</span><span>${value}</span></div>`;
  return `<div class="card" style="margin:12px 0 0;padding:14px;display:grid;gap:10px">
    <div class="toolbar" style="margin:0;justify-content:space-between"><h3 style="margin:0">${W.title}</h3><span class="pill ${x.locked ? 'green' : 'amber'}">${x.locked ? `Settled${x.lockedAt ? ` ${esc(shortDate(x.lockedAt))}` : ''}` : 'Estimate'}</span></div>
    <div><div class="toolbar" style="margin:0 0 6px;justify-content:space-between"><span><b>${x.ticketsSold}</b> of ${x.target} tickets sold through the platform</span><span>${x.targetMet ? `You get ${x.highPct}%` : `${x.ticketsToGo} to go for ${x.highPct}%`}</span></div>
      <div role="progressbar" aria-valuenow="${x.ticketsSold}" aria-valuemin="0" aria-valuemax="${x.target}" style="height:12px;background:var(--ink-2,#222);border:1px solid var(--line-2,#444)"><div style="height:100%;width:${pct}%;background:${x.targetMet ? '#6fcfae' : 'var(--mustard,#d9a531)'}"></div></div></div>
    <div class="kv">
      ${line('Ticket money through the platform (online and at the door)', money(x.ticketMoneyPesewas))}
      ${x.evolveitPesewas ? line('Less the platform’s part (EvolveIT)', `− ${money(x.evolveitPesewas)}`) : ''}
      ${line('Ticket proceeds', money(x.proceedsPesewas))}
      ${line(`${W.share} at ${x.ratePct}%`, money(x.sharePesewas), true)}
      ${x.outsideTickets ? line(`${W.sold}: ${x.outsideTickets}${x.outsidePricePesewas ? ` × ${money(x.outsidePricePesewas)}` : ''}`, x.outsidePricePesewas ? money(x.outsideMoneyPesewas) : 'price not set yet') : ''}
      ${x.outsideOwedPesewas ? line(`The club’s ${100 - x.lowPct}% of outside tickets`, `− ${money(x.outsideOwedPesewas)}`) : ''}
      ${line(W.earn, money(x.netPesewas), true)}
      ${line(W.paid, money(x.paidPesewas))}
      ${line(x.duePesewas >= 0 ? 'Still to be paid' : W.owe, money(Math.abs(x.duePesewas)), true)}
    </div>
    ${x.outsidePriceMissing ? '<p class="foot-small" style="margin:0">The club hasn’t set the price for outside tickets yet, so they aren’t in the figure.</p>' : ''}
    <p class="foot-small" style="margin:0">${x.locked ? 'These figures are final for this night.' : `Rule: ${x.target} tickets sold through the platform gets ${x.highPct}% of the ticket proceeds; below that, or tickets sold outside the system, ${x.lowPct}%. Final once the club settles the night.`} Tables and drinks are not part of it.</p>
  </div>`;
}

// ── Finance: every organiser night, what's due, the deal, settling and paying ──
// Finance sees it; a manager, director or super admin sets the deal, locks a night and records a
// payment (an existing settlement, against that night).
const cedis = v => { const n = Number(String(v || '').replace(/[^\d.]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
export async function organisersView(el, { sapi, sheet, say, busy }) {
  const d = await sapi('/api/admin/organiser-earnings');
  const again = () => organisersView(el, { sapi, sheet, say, busy });
  el.innerHTML = `<h1>Organisers</h1><p class="lead" style="margin:0">Outside organisers’ nights. Selling the target (150 by default) through the platform earns them 100% of the ticket proceeds, otherwise 90%. Tickets they sold outside the system owe the club 10%.</p>
    <div class="kv" style="margin-top:12px"><div class="kv-total"><span>Due to organisers (settled nights)</span><span>${money(d.totals.duePesewas)}</span></div><div><span>Estimated, nights not settled yet</span><span>${money(d.totals.estimatedPesewas)}</span></div></div>
    <div id="orgMsg"></div>
    ${d.nights.map((n, i) => { const x = n.earnings; return `<details class="card" style="margin:12px 0 0;padding:12px"><summary style="cursor:pointer;display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:baseline">
        <span><b>${esc(n.eventName)}</b> · ${esc(shortDate(n.date))}<br><span class="foot-small">${esc(n.organiserName || 'Organiser')} · ${x.ticketsSold}/${x.target} tickets · ${x.ratePct}% · ${n.entries.total} in</span></span>
        <span style="text-align:right">${x.duePesewas >= 0 ? `Due <b>${money(x.duePesewas)}</b>` : `They owe <b>${money(-x.duePesewas)}</b>`}<br><span class="pill ${x.locked ? 'green' : 'amber'}">${x.locked ? 'Settled' : 'Estimate'}</span></span></summary>
      ${earningsCard(x, { forClub: true })}
      ${entriesTable(n.entries)}
      ${d.canLock ? `<div class="btn-row" style="margin-top:10px">${x.locked ? '' : `<button class="mid" data-deal="${i}">The deal</button>`}<button class="mid" data-lock="${i}">${x.locked ? 'Unlock' : 'Settle (lock the figures)'}</button>${n.organiserId ? `<button class="mid" data-pay="${i}">Record a payment</button>` : ''}</div>` : ''}
    </details>`; }).join('') || '<p class="muted">No nights have an outside organiser yet.</p>'}`;
  const msg = $('#orgMsg', el);
  $$('[data-lock]', el).forEach(b => b.onclick = async () => {
    const n = d.nights[b.dataset.lock];
    try { await busy(b, () => sapi('/api/admin/organiser-earnings/lock', { method: 'POST', body: { eventId: n.eventId, unlock: n.earnings.locked } })); await again(); say($('#orgMsg', el), n.earnings.locked ? 'Unlocked: worked out again from the night’s sales.' : 'Settled: these figures are now final.', 'good'); }
    catch (e) { say(msg, e.message, 'bad'); }
  });
  $$('[data-deal]', el).forEach(b => b.onclick = () => {
    const n = d.nights[b.dataset.deal], x = n.earnings;
    const { box, close } = sheet(`<h2>The deal · ${esc(n.eventName)}</h2>
      <div class="sfield"><label for="dT">Tickets to sell through the platform</label><input id="dT" inputmode="numeric" value="${x.target}"></div>
      <div class="sfield"><label for="dH">Their share when they reach it (%)</label><input id="dH" inputmode="numeric" value="${x.highPct}"></div>
      <div class="sfield"><label for="dL">Their share otherwise (%)</label><input id="dL" inputmode="numeric" value="${x.lowPct}"><span class="hint">Also used for tickets sold outside the system: the club keeps the rest.</span></div>
      <div class="sfield"><label for="dP">Price of a ticket sold outside the system (GHS)</label><input id="dP" inputmode="decimal" value="${x.outsidePricePesewas ? x.outsidePricePesewas / 100 : ''}"><span class="hint">To work out the club’s part of outside tickets counted at the door.</span></div>
      <div id="dMsg"></div><div class="sheet-dock"><button class="big" id="dGo">Save the deal</button></div>`, { label: 'The deal' });
    $('#dGo', box).onclick = async () => {
      const price = $('#dP', box).value.trim() ? cedis($('#dP', box).value) : 0;
      const deal = { target: Number($('#dT', box).value), highPct: Number($('#dH', box).value), lowPct: Number($('#dL', box).value), outsidePricePesewas: price };
      try { await busy($('#dGo', box), () => sapi('/api/admin/organiser-deal', { method: 'POST', body: { eventId: n.eventId, deal } })); close(); await again(); }
      catch (e) { say($('#dMsg', box), e.message, 'bad'); }
    };
  });
  $$('[data-pay]', el).forEach(b => b.onclick = () => {
    const n = d.nights[b.dataset.pay];
    const { box, close } = sheet(`<h2>Payment to ${esc(n.organiserName || 'the organiser')}</h2><p class="lead" style="margin:0">${esc(n.eventName)} · still due ${money(n.earnings.duePesewas)}</p>
      <div class="sfield"><label for="pA">Amount paid (GHS)</label><input id="pA" inputmode="decimal" value="${n.earnings.duePesewas > 0 ? n.earnings.duePesewas / 100 : ''}"></div>
      <div class="sfield"><label for="pM">How</label><select id="pM"><option value="momo">MoMo</option><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option><option value="other">Other</option></select></div>
      <div class="sfield"><label for="pR">Reference</label><input id="pR" maxlength="120" autocomplete="off" placeholder="MoMo or bank reference"></div>
      <div id="pMsg"></div><div class="sheet-dock"><button class="big" id="pGo">Record the payment</button></div>`, { label: 'Record a payment' });
    $('#pGo', box).onclick = async () => {
      const amount = cedis($('#pA', box).value);
      if (!(amount > 0)) { say($('#pMsg', box), 'Enter the amount paid.', 'bad'); return; }
      try { await busy($('#pGo', box), () => sapi('/api/admin/settlements', { method: 'POST', body: { organizerId: n.organiserId, eventId: n.eventId, amountPesewas: amount, method: $('#pM', box).value, reference: $('#pR', box).value } })); close(); await again(); }
      catch (e) { say($('#pMsg', box), e.message, 'bad'); }
    };
  });
}
