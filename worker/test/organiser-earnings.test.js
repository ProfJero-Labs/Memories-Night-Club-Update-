// Every entry at the door (paid or not) and what an outside organiser earns: 100% of the ticket
// proceeds at 150 tickets sold through the system, otherwise 90%; outside tickets owe the club 10%.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';
import { computeEarnings, countEntries, dealOf, cleanDeal } from '../src/entries.js';

let ip = 0;
function setup() {
  const { store, env } = createMockEnv();
  env.PUBLIC_SITE_URL = 'https://memories.test';
  store.seed('events', 'ev1', { name: 'Amapiano Night', date: new Date().toISOString(), active: true, visibility: 'public', organiserId: 'org1' });
  store.seed('events', 'ev2', { name: 'Someone else', date: new Date().toISOString(), active: true, visibility: 'public', organiserId: 'org2' });
  store.seed('ticket_types', 'reg', { eventId: 'ev1', name: 'Regular', pricePesewas: 10000, admits: 1, remaining: 500, active: true });
  const people = { door: ['Kofi Door', 'doorStaff'], door2: ['Abena Door', 'doorStaff'], mgr: ['Akos Manager', 'manager'], em: ['Esi Events', 'eventManager'], fin: ['Yaa Finance', 'finance'], org1: ['Ama Organiser', 'organiser'], org2: ['Other Organiser', 'organiser'], sec: ['Yaw Security', 'security'], sa: ['Boss', 'superAdmin'] };
  for (const [uid, [name, role]] of Object.entries(people)) store.seed('users', uid, { name, role, phone: `02400005${Object.keys(people).indexOf(uid)}0` });
  const call = async (method, path, { body, who } = {}) => {
    const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.97.${Math.floor(++ip / 250)}.${ip % 250}` };
    if (who) headers.Authorization = `Bearer ${await idToken({ role: people[who][1] }, { uid: who })}`;
    const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, data: JSON.parse((await r.text()) || '{}') };
  };
  return { store, call };
}
const ok = (r, what) => { assert.ok(r.status === 200, `${what}: ${r.status} ${r.data.error || ''}`); return r.data; };
// Paid ticket orders, as checkout and the gate leave them (EvolveIT's part recorded on each).
function sell(store, n, { eventId = 'ev1', each = 10000, evolveitPct = 10, channel = 'online', quantity = 1 } = {}) {
  for (let i = 0; i < n; i++) {
    const oid = `o_${channel}_${store.list('orders').length}`;
    store.seed('orders', oid, { kind: 'ticket', channel, eventId, status: 'confirmed', quantity, amountPesewas: each * quantity, evolveitSharePesewas: Math.round(each * quantity * evolveitPct / 100) });
    for (let q = 0; q < quantity; q++) store.seed('tickets', `${oid}_${q}`, { eventId, status: 'valid', admitCount: 1, channel, reference: oid });
  }
}

test('the deal: 150 tickets through the system = 100%, 149 = 90%; EvolveIT’s part comes off first', () => {
  const deal = dealOf({});
  assert.deepEqual(deal, { target: 150, highPct: 100, lowPct: 90, outsidePricePesewas: 0 });
  const orders = n => Array.from({ length: n }, () => ({ kind: 'ticket', status: 'confirmed', quantity: 1, amountPesewas: 10000, evolveitSharePesewas: 1000 }));
  const at150 = computeEarnings({ deal, orders: orders(150) });
  assert.deepEqual([at150.ticketsSold, at150.targetMet, at150.ratePct, at150.proceedsPesewas, at150.sharePesewas], [150, true, 100, 150 * 9000, 150 * 9000]);
  const at149 = computeEarnings({ deal, orders: orders(149) });
  assert.deepEqual([at149.targetMet, at149.ratePct, at149.ticketsToGo, at149.sharePesewas], [false, 90, 1, Math.round(149 * 9000 * 0.9)]);
  // Comps, tables, test sales and voided sales don't count towards the 150 or the money.
  const noise = [{ kind: 'comp', status: 'confirmed', quantity: 5, amountPesewas: 0 }, { kind: 'table', status: 'confirmed', amountPesewas: 300000 }, { kind: 'ticket', status: 'confirmed', test: true, quantity: 1, amountPesewas: 10000 }, { kind: 'ticket', status: 'voided', quantity: 1, amountPesewas: 10000 }];
  assert.equal(computeEarnings({ deal, orders: [...orders(149), ...noise] }).ticketsSold, 149);
});

test('outside tickets: the club’s 10% is owed by the organiser and taken off; payments made so far leave what’s due', () => {
  const deal = { ...dealOf({}), outsidePricePesewas: 10000 };
  const orders = Array.from({ length: 160 }, () => ({ kind: 'ticket', status: 'confirmed', quantity: 1, amountPesewas: 10000, evolveitSharePesewas: 0 }));
  const e = computeEarnings({ deal, orders, outsideCount: 40, paidPesewas: 500000 });
  assert.deepEqual([e.ratePct, e.sharePesewas, e.outsideMoneyPesewas, e.outsideOwedPesewas, e.netPesewas, e.duePesewas], [100, 1600000, 400000, 40000, 1560000, 1060000]);
  // No outside price set yet: the count still shows, flagged, and nothing is guessed.
  const missing = computeEarnings({ deal: dealOf({}), orders, outsideCount: 40 });
  assert.deepEqual([missing.outsidePriceMissing, missing.outsideOwedPesewas], [true, 0]);
  // Never used the system at all: 0 sold through it, 90% of nothing, and the organiser owes the club.
  const none = computeEarnings({ deal, orders: [], outsideCount: 150 });
  assert.deepEqual([none.ratePct, none.sharePesewas, none.netPesewas], [90, 0, -150000]);
});

test('a deal typed in the control room is checked', () => {
  assert.deepEqual(cleanDeal({ target: '', highPct: '', lowPct: '' }).deal, { target: 150, highPct: 100, lowPct: 90, outsidePricePesewas: 0 });
  assert.match(cleanDeal({ highPct: 80, lowPct: 90 }).error, /lower rate/);
  assert.match(cleanDeal({ target: 0 }).error, /target/);
  assert.match(cleanDeal({ highPct: 101 }).error, /0 to 100/);
});

test('door: let someone in with no ticket, with a reason; they count in the headcount; undo for 2 minutes', async () => {
  const { store, call } = setup();
  sell(store, 2); store.list('tickets').forEach(t => store.seed('tickets', t.id, { ...t.fields, status: 'used' }));
  const g = ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'guestlist', count: 3 } }), 'guest list');
  assert.equal(g.counted, 3);
  ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'outside', count: 5 } }), 'outside');
  ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'crew' } }), 'crew');
  assert.match((await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'other' } })).data.error, /who they are/);
  assert.match((await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'vip' } })).data.error, /Pick why/);
  assert.match((await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'crew', count: 50 } })).data.error, /1 to 20/);
  let s = ok(await call('GET', '/api/door/summary?eventId=ev1', { who: 'door' }), 'summary');
  assert.deepEqual([s.admitted, s.noTicket], [2 + 3 + 5 + 1, 9]);
  // Someone else can't undo it; the person who counted can; a manager can any time.
  assert.equal((await call('POST', '/api/door/let-in/undo', { who: 'door2', body: { entryId: g.entryId } })).status, 403);
  ok(await call('POST', '/api/door/let-in/undo', { who: 'door', body: { entryId: g.entryId } }), 'undo');
  assert.match((await call('POST', '/api/door/let-in/undo', { who: 'door', body: { entryId: g.entryId } })).data.error, /Already undone/);
  s = ok(await call('GET', '/api/door/summary?eventId=ev1', { who: 'door' }), 'summary after undo');
  assert.equal(s.admitted, 2 + 5 + 1);
  // Old tap: only a manager can undo it.
  const old = store.list('door_entries').find(e => e.fields.reason === 'crew');
  store.seed('door_entries', old.id, { ...old.fields, at: new Date(Date.now() - 10 * 60e3) });
  assert.match((await call('POST', '/api/door/let-in/undo', { who: 'door', body: { entryId: old.id } })).data.error, /2 minutes/);
  ok(await call('POST', '/api/door/let-in/undo', { who: 'mgr', body: { entryId: old.id } }), 'manager undo');
  assert.ok(store.list('audit_logs').some(a => a.fields.action === 'DOOR_LET_IN'));
});

test('door: who may count (club staff, not the organiser or security); a phone with no signal sends it once', async () => {
  const { store, call } = setup();
  for (const who of ['org1', 'sec', 'fin']) assert.equal((await call('POST', '/api/door/let-in', { who, body: { eventId: 'ev1', reason: 'guestlist' } })).status, 403, who);
  const localId = 'a'.repeat(32), at = new Date(Date.now() - 30 * 60e3).toISOString();
  ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'guest', count: 2, localId, at } }), 'sent');
  const again = ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'guest', count: 2, localId, at } }), 'sent twice');
  assert.equal(again.already, true);
  assert.equal(store.list('door_entries').length, 1);
  assert.equal(new Date(store.get('door_entries', localId).fields.at).toISOString(), at, 'kept the time they came in');
});

test('counts: every entry, paid through the system, paid outside it, or free', async () => {
  const { store, call } = setup();
  sell(store, 3); sell(store, 2, { channel: 'gate' });
  store.list('tickets').forEach(t => store.seed('tickets', t.id, { ...t.fields, status: 'used' }));
  store.seed('tickets', 'comp1', { eventId: 'ev1', status: 'used', admitCount: 2, comp: true });
  for (const [reason, count] of [['guestlist', 4], ['outside', 6], ['crew', 1]]) ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason, count } }), reason);
  const c = ok(await call('GET', '/api/door/gate/counts?eventId=ev1', { who: 'org1' }), 'counts');
  const e = c.entries;
  assert.deepEqual([e.paidOnline, e.paidGate, e.paidSystem, e.paidOutside, e.comps, e.free, e.total], [3, 2, 5, 6, 2, 2 + 4 + 1, 5 + 2 + 11]);
  assert.equal(c.inside, 18);
  assert.equal(countEntries({}).total, 0);
});

test('the organiser sees their entries and their earnings on My nights (their own nights only)', async () => {
  const { store, call } = setup();
  sell(store, 120, { evolveitPct: 0 }); sell(store, 30, { channel: 'gate', evolveitPct: 0 }); sell(store, 10, { eventId: 'ev2' });
  ok(await call('POST', '/api/door/let-in', { who: 'door', body: { eventId: 'ev1', reason: 'guestlist', count: 7 } }), 'guests');
  const ov = ok(await call('GET', '/api/admin/organiser/overview', { who: 'org1' }), 'overview');
  assert.deepEqual(ov.events.map(e => e.eventId), ['ev1']);
  const n = ov.events[0];
  assert.deepEqual([n.earnings.ticketsSold, n.earnings.targetMet, n.earnings.ratePct, n.earnings.sharePesewas, n.earnings.locked], [150, true, 100, 1500000, false]);
  assert.equal(n.entries.byReason.guestlist, 7);
  // One sale voided: 149, so 90%.
  const o = store.list('orders')[0]; store.seed('orders', o.id, { ...o.fields, status: 'voided' });
  const ov2 = ok(await call('GET', '/api/admin/organiser/overview', { who: 'org1' }), 'overview');
  assert.deepEqual([ov2.events[0].earnings.ticketsSold, ov2.events[0].earnings.ratePct], [149, 90]);
});

test('finance: every organiser night with what’s due; a manager locks the figures; payments count against them', async () => {
  const { store, call } = setup();
  sell(store, 150, { evolveitPct: 0 });
  assert.equal((await call('GET', '/api/admin/organiser-earnings', { who: 'org1' })).status, 403);
  assert.equal((await call('GET', '/api/admin/organiser-earnings', { who: 'door' })).status, 403);
  const list = ok(await call('GET', '/api/admin/organiser-earnings', { who: 'fin' }), 'finance list');
  assert.deepEqual(list.nights.map(n => n.eventId).sort(), ['ev1', 'ev2']);
  assert.equal(list.canLock, false, 'finance sees, a manager locks');
  assert.equal((await call('POST', '/api/admin/organiser-earnings/lock', { who: 'fin', body: { eventId: 'ev1' } })).status, 403);
  const lock = ok(await call('POST', '/api/admin/organiser-earnings/lock', { who: 'mgr', body: { eventId: 'ev1' } }), 'lock');
  assert.equal(lock.figures.netPesewas, 1500000);
  // A late refund doesn't move locked figures.
  const o = store.list('orders')[0]; store.seed('orders', o.id, { ...o.fields, status: 'refunded' });
  ok(await call('POST', '/api/admin/settlements', { who: 'mgr', body: { organizerId: 'org1', eventId: 'ev1', amountPesewas: 1000000, method: 'momo', reference: 'MOMO-1' } }), 'paid');
  const after = ok(await call('GET', '/api/admin/organiser-earnings', { who: 'fin' }), 'after');
  const n = after.nights.find(x => x.eventId === 'ev1').earnings;
  assert.deepEqual([n.locked, n.ratePct, n.netPesewas, n.paidPesewas, n.duePesewas], [true, 100, 1500000, 1000000, 500000]);
  assert.equal(after.totals.duePesewas, 500000);
  // Unlock: worked out again from what's there now (149 tickets: 90%).
  ok(await call('POST', '/api/admin/organiser-earnings/lock', { who: 'mgr', body: { eventId: 'ev1', unlock: true } }), 'unlock');
  const live = ok(await call('GET', '/api/admin/organiser-earnings', { who: 'fin' }), 'live').nights.find(x => x.eventId === 'ev1').earnings;
  assert.deepEqual([live.locked, live.ratePct], [false, 90]);
});

test('the deal on a night: a manager sets it; finance, an event manager or the organiser can’t; locked nights can’t change', async () => {
  const { store, call } = setup();
  const deal = { target: 100, highPct: 100, lowPct: 85, outsidePricePesewas: 12000 };
  for (const who of ['fin', 'em', 'org1', 'door']) assert.equal((await call('POST', '/api/admin/organiser-deal', { who, body: { eventId: 'ev1', deal } })).status, 403, who);
  assert.match((await call('POST', '/api/admin/organiser-deal', { who: 'mgr', body: { eventId: 'ev1', deal: { highPct: 80, lowPct: 90 } } })).data.error, /lower rate/);
  ok(await call('POST', '/api/admin/organiser-deal', { who: 'mgr', body: { eventId: 'ev1', deal } }), 'manager');
  assert.deepEqual(store.get('events', 'ev1').fields.deal, deal);
  // Editing the night in the control room keeps the deal.
  ok(await call('POST', '/api/admin/events', { who: 'sa', body: { id: 'ev1', name: 'Amapiano Night (renamed)', date: new Date().toISOString(), organiserId: 'org1' } }), 'night edited');
  assert.deepEqual(store.get('events', 'ev1').fields.deal, deal, 'the deal is kept');
  sell(store, 100, { evolveitPct: 0 });
  const ov = ok(await call('GET', '/api/admin/organiser/overview', { who: 'org1' }), 'overview');
  assert.deepEqual([ov.events[0].earnings.target, ov.events[0].earnings.ratePct], [100, 100]);
  ok(await call('POST', '/api/admin/organiser-earnings/lock', { who: 'mgr', body: { eventId: 'ev1' } }), 'lock');
  assert.match((await call('POST', '/api/admin/organiser-deal', { who: 'mgr', body: { eventId: 'ev1', deal } })).data.error, /locked/);
});
