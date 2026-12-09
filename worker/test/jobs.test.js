// One person, more than one job (owner, Dec 2026): a waiter who also works the door gets the door's
// permissions on top of their own; who can give a job is unchanged; taking it away works at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';

let ip = 0;
function setup() {
  const { store, env } = createMockEnv();
  env.PUBLIC_SITE_URL = 'https://memories.test';
  store.seed('events', 'fri', { name: 'Friday', date: '2099-01-01T22:00:00Z', active: true, visibility: 'public' });
  const people = { hr: ['Abena HR', 'hrManager'], d1: ['Nana Director', 'director'], w1: ['Efua Waiter', 'waitStaff'] };
  for (const [uid, [name, role]] of Object.entries(people)) store.seed('users', uid, { name, role, phone: `02400003${Object.keys(people).indexOf(uid)}0` });
  const as = uid => ({ uid, role: people[uid][1] });
  const call = async (method, path, { body, who } = {}) => {
    const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.97.${Math.floor(++ip / 250)}.${ip % 250}` };
    if (who) headers.Authorization = `Bearer ${await idToken({ role: who.role }, { uid: who.uid })}`;
    const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, data: JSON.parse((await r.text()) || '{}') };
  };
  return { store, call, HR: as('hr'), D1: as('d1'), W1: as('w1') };
}
const ok = (r, what) => { assert.ok(r.status === 200, `${what}: ${r.status} ${r.data.error || ''}`); return r.data; };

test('a waiter who also works the door: door permissions on top, their screen stays the waiter’s', async () => {
  const ctx = setup();
  assert.equal((await ctx.call('GET', '/api/door/summary?eventId=fri', { who: ctx.W1 })).status, 403, 'a waiter alone can’t');
  ok(await ctx.call('POST', '/api/admin/people/update', { who: ctx.HR, body: { uid: 'w1', extraRoles: ['doorStaff'] } }), 'HR adds the door job');
  assert.deepEqual(ctx.store.get('users', 'w1').fields.extraRoles, ['doorStaff']);
  ok(await ctx.call('GET', '/api/door/summary?eventId=fri', { who: ctx.W1 }), 'now the door works');
  const me = ok(await ctx.call('GET', '/api/ops/me', { who: ctx.W1 }), 'me');
  assert.equal(me.role, 'waitStaff'); assert.deepEqual(me.roles, ['waitStaff', 'doorStaff']);
  const list = ok(await ctx.call('GET', '/api/admin/people', { who: ctx.HR }), 'people').staff.find(s => s.uid === 'w1');
  assert.deepEqual(list.extraNames, ['Front office']);
  // Taken away: works on the very next request.
  ok(await ctx.call('POST', '/api/admin/people/update', { who: ctx.HR, body: { uid: 'w1', extraRoles: [] } }), 'removed');
  assert.equal((await ctx.call('GET', '/api/door/summary?eventId=fri', { who: ctx.W1 })).status, 403);
});

test('who can give a job is unchanged: HR can’t add a director or finance job; nobody gets admin this way; not your own', async () => {
  const ctx = setup();
  assert.equal((await ctx.call('POST', '/api/admin/people/update', { who: ctx.HR, body: { uid: 'w1', extraRoles: ['finance'] } })).status, 403);
  assert.equal((await ctx.call('POST', '/api/admin/people/add', { who: ctx.HR, body: { name: 'Yaw', phone: '0245550101', role: 'waitStaff', extraRoles: ['director'] } })).status, 403);
  ok(await ctx.call('POST', '/api/admin/people/update', { who: ctx.D1, body: { uid: 'w1', extraRoles: ['superAdmin', 'cashier'] } }), 'director');
  assert.deepEqual(ctx.store.get('users', 'w1').fields.extraRoles, ['cashier'], 'admin is never an extra job');
  assert.equal((await ctx.call('POST', '/api/admin/people/update', { who: ctx.HR, body: { uid: 'hr', extraRoles: ['waitStaff'] } })).status >= 400, true, 'not your own');
  const added = ok(await ctx.call('POST', '/api/admin/people/add', { who: ctx.HR, body: { name: 'Yaw Bar', phone: '0245550102', role: 'barStaff', extraRoles: ['waitStaff'] } }), 'add with two jobs');
  assert.deepEqual(ctx.store.get('users', added.uid).fields.extraRoles, ['waitStaff']);
});
