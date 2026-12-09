// The door with no signal: a phone downloads tonight's list (hashes, never tokens), admits from it,
// and sends the admissions when signal is back. A ticket used twice is caught; resending is harmless.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';
import { tokenHash } from '../src/door.js';

const T = n => String(n).padStart(2, '0').repeat(32);
const L = n => String(n).padStart(2, '0').repeat(16);
function seed(store) {
  store.seed('events', 'fri', { name: 'Friday', date: '2099-01-01T22:00:00Z', active: true, visibility: 'public', organiserId: 'org-A' });
  store.seed('events', 'sat', { name: 'Saturday', date: '2099-01-02T22:00:00Z', active: true, visibility: 'public' });
  store.seed('tickets', T(1), { customerName: 'Ama Owusu', phoneLast4: '4567', eventId: 'fri', type: 'Regular', admitCount: 1, displayCode: 'MEM-010101', status: 'valid' });
  store.seed('tickets', T(2), { customerName: 'Kofi Mensah', eventId: 'fri', type: 'Group', admitCount: 4, displayCode: 'MEM-020202', status: 'valid' });
  store.seed('tickets', T(4), { customerName: 'Gone', eventId: 'fri', admitCount: 1, displayCode: 'MEM-040404', status: 'valid', revoked: true });
  store.seed('tickets', T(5), { customerName: 'Ama Sat', eventId: 'sat', admitCount: 1, displayCode: 'MEM-050505', status: 'valid' });
}
async function call(env, method, path, body, claims = { role: 'doorStaff' }, uid = 'door-a') {
  const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers: { Authorization: `Bearer ${await idToken(claims, { uid })}`, 'CF-Connecting-IP': '10.4.4.4' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  return { status: r.status, text: await r.clone().text(), data: await r.json() };
}

test('the list for one night: hashes, never tokens; used and cancelled marked', async () => {
  const { store, env } = createMockEnv(); seed(store);
  const r = await call(env, 'GET', '/api/door/pack?eventId=fri');
  assert.equal(r.status, 200);
  assert.equal(r.data.tickets.length, 3, 'Friday only');
  assert.ok(!r.text.includes(T(1)), 'no token in the list');
  const ama = r.data.tickets.find(t => t.code === 'MEM-010101');
  assert.equal(ama.h, await tokenHash(T(1)));
  assert.equal(ama.name, 'Ama'); assert.equal(ama.last4, '4567'); assert.equal(ama.used, false);
  assert.equal(r.data.tickets.find(t => t.code === 'MEM-040404').off, true);
  assert.equal((await call(env, 'GET', '/api/door/pack?eventId=fri', null, { role: 'waitStaff' })).status, 403, 'door jobs only');
  assert.equal((await call(env, 'GET', '/api/door/pack?eventId=sat', null, { role: 'organiser' }, 'org-A')).status, 403, 'an organiser gets only their own nights');
});

test('sending offline admissions: marked used once, a double entry is caught, resending changes nothing', async () => {
  const { store, env } = createMockEnv(); seed(store);
  const at = new Date(Date.now() - 5 * 60e3).toISOString();
  const r = await call(env, 'POST', '/api/door/sync', { eventId: 'fri', items: [
    { id: L(1), h: await tokenHash(T(1)), at },
    { id: L(2), code: 'mem-020202', at },
    { id: L(3), h: await tokenHash(T(4)), at },
    { id: L(4), h: await tokenHash(T(5)), at },
  ] });
  assert.deepEqual(r.data.results.map(x => x.code), ['ok', 'ok', 'cancelled', 'invalid'], 'Saturday’s ticket is not on Friday’s list');
  const t1 = store.get('tickets', T(1)).fields;
  assert.equal(t1.status, 'used'); assert.equal(t1.checkedInAt, at, 'the time they came in, not the time it was sent'); assert.equal(t1.checkedInOffline, true);
  assert.equal(store.get('checkins', L(1)).fields.offline, true);
  // The same phone sends again (the answer was lost): nothing doubles.
  const again = await call(env, 'POST', '/api/door/sync', { eventId: 'fri', items: [{ id: L(1), h: await tokenHash(T(1)), at }] });
  assert.equal(again.data.results[0].code, 'ok'); assert.equal(again.data.results[0].again, true);
  assert.equal(store.list('checkins').length, 2);
  // A second phone let the same ticket in while offline too: caught and logged for the manager.
  const dup = await call(env, 'POST', '/api/door/sync', { eventId: 'fri', items: [{ id: L(9), h: await tokenHash(T(1)), at }] }, { role: 'doorStaff' }, 'door-b');
  assert.equal(dup.data.results[0].code, 'used'); assert.equal(dup.data.results[0].name, 'Ama');
  assert.equal(store.list('audit_logs').filter(l => l.fields.action === 'OFFLINE_DOUBLE_ENTRY').length, 1);
  // Headcount counts them like any scan.
  assert.equal((await call(env, 'GET', '/api/door/summary?eventId=fri')).data.admitted, 5);
});

test('a time in the future is replaced by the time it arrived', async () => {
  const { store, env } = createMockEnv(); seed(store);
  await call(env, 'POST', '/api/door/sync', { eventId: 'fri', items: [{ id: L(1), h: await tokenHash(T(1)), at: '2999-01-01T00:00:00Z' }] });
  assert.ok(Date.parse(store.get('tickets', T(1)).fields.checkedInAt) <= Date.now());
});
