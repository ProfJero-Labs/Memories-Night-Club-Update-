// A5: every staff route, independently of the UI. For each route: no token → 401, a signed-in
// account with no staff role → 401, and every staff role outside the allowed set → 403. Allowed
// roles must get past authorization (any status other than 401/403). docs/AUTHZ.md mirrors this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';

// The website and the nights are the administrator's and Media's; ticket money is the Event
// manager's; managers run the night only (their routes are under /api/ops/).
const ALL = ['superAdmin', 'director', 'manager', 'eventManager', 'media', 'doorStaff', 'organiser'];
const CMS = ['superAdmin', 'media'];
const DOORS = ALL.filter(r => r !== 'media'); // Media runs the website, not the door
const TICKET_MONEY = ['superAdmin', 'eventManager']; // not the director: tickets are the events side
const MONEY = ['superAdmin']; // the ticket side: not the director's
const SUPER = ['superAdmin'];

export const MATRIX = [
  ['POST', '/api/checkin', DOORS, { token: 'x' }],
  ['GET', '/api/door/events', DOORS],
  ['GET', '/api/door/summary?eventId=e1', DOORS.filter(r => r !== 'organiser')],
  ['GET', '/api/door/search?eventId=e1&q=am', DOORS.filter(r => r !== 'organiser')],
  ['POST', '/api/send-sms', MONEY, { recipients: [], message: 'x' }],
  ['GET', '/api/balance', MONEY],
  ['POST', '/api/admin/sms/send', MONEY, { recipients: [], message: 'x' }],
  ['GET', '/api/admin/sms/balance', MONEY],
  ['GET', '/api/admin/me', ALL],
  ['GET', '/api/admin/overview', TICKET_MONEY],
  ['GET', '/api/admin/events', [...TICKET_MONEY, 'media']], // Media lists the nights it adds and edits
  ['GET', '/api/admin/events/e1', CMS],
  ['POST', '/api/admin/events', CMS, { name: 'N', date: '2099-01-01T22:00:00Z' }],
  ['DELETE', '/api/admin/events/e1', CMS], // Media deletes nights too (Dec 2026); never one with sales
  ['POST', '/api/admin/ticket-types', CMS, { eventId: 'e1', name: 'T', pricePesewas: 1000 }],
  ['DELETE', '/api/admin/ticket-types/t1', CMS],
  ['POST', '/api/admin/table-packages', CMS, { eventId: 'e1', name: 'P', pricePesewas: 1000 }],
  ['DELETE', '/api/admin/table-packages/p1', CMS],
  ['POST', '/api/admin/bottles', CMS, { name: 'B', pricePesewas: 1000 }],
  ['DELETE', '/api/admin/bottles/b1', CMS],
  ['GET', '/api/admin/bottles', CMS],
  ['GET', '/api/admin/orders', TICKET_MONEY],
  ['POST', '/api/admin/comps', CMS, { eventId: 'e1', name: 'Guest' }],
  ['POST', '/api/admin/raffles', CMS, { eventId: 'e1', prize: 'x', cap: 5 }],
  ['POST', '/api/admin/raffle/draw', CMS, { raffleId: 'r1' }],
  ['GET', '/api/admin/requests', CMS],
  ['POST', '/api/admin/requests/q1', CMS, { note: 'x' }],
  ['GET', '/api/admin/installments', MONEY],
  ['GET', '/api/admin/refunds', MONEY],
  ['POST', '/api/admin/refunds/mark', MONEY, { source: 'checkout', id: 'x', note: 'n' }],
  ['POST', '/api/admin/installments/resend-sms', MONEY, { planId: 'MEM-AB1234' }],
  ['GET', '/api/admin/settings', CMS], // Media runs the website, its look included
  ['POST', '/api/admin/settings', CMS, { venue: 'x' }],
  ['GET', '/api/admin/organisers', CMS],
  ['GET', '/api/admin/staff', SUPER],
  ['POST', '/api/admin/set-role', SUPER, { email: 'a@b.c', role: 'doorStaff' }],
  ['GET', '/api/admin/organiser/overview', ['organiser', 'superAdmin']],
  // Free entries are counted by club staff, never the organiser (what they owe depends on them).
  ['POST', '/api/door/let-in', ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff'], { eventId: 'e1', reason: 'guestlist' }],
  ['POST', '/api/door/let-in/undo', ['superAdmin', 'director', 'manager', 'eventManager', 'doorStaff'], { entryId: 'x'.repeat(32) }],
  // What organisers earn: finance also sees it (finance isn't in ALL); managers and up lock and set deals.
  ['GET', '/api/admin/organiser-earnings', ['superAdmin', 'director', 'manager']],
  ['POST', '/api/admin/organiser-earnings/lock', ['superAdmin', 'director', 'manager'], { eventId: 'e1' }],
  ['POST', '/api/admin/organiser-deal', ['superAdmin', 'director', 'manager'], { eventId: 'e1', deal: {} }],
];

function seed(store) {
  store.seed('events', 'e1', { name: 'Night', date: '2099-01-01T22:00:00Z', visibility: 'public', active: true, organiserId: 'someone-else' });
  store.seed('ticket_types', 't1', { eventId: 'e1', name: 'T', pricePesewas: 1000, active: true });
}
async function call(env, method, path, token, body) {
  const headers = { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env);
  return res.status;
}

for (const [method, path, allowed, body] of MATRIX) {
  test(`authz ${method} ${path}: allowed ${allowed.join(', ')}`, async () => {
    const { store, env } = createMockEnv(); seed(store);
    assert.equal(await call(env, method, path, null, body), 401, 'no token');
    assert.equal(await call(env, method, path, 'not-a-jwt', body), 401, 'garbage token');
    assert.equal(await call(env, method, path, await idToken({}), body), 401, 'signed in, no staff role');
    assert.equal(await call(env, method, path, await idToken({ role: 'superAdmin' }, { projectId: 'other-project' }), body), 401, 'token for another Firebase project');
    for (const role of ALL) {
      const claims = role === 'superAdmin' ? { role, admin: true } : { role };
      const status = await call(env, method, path, await idToken(claims), body);
      if (allowed.includes(role)) assert.ok(![401, 403].includes(status), `${role} should be allowed, got ${status}`);
      else assert.equal(status, 403, `${role} should be forbidden`);
    }
  });
}

test('set-role: a manager cannot grant roles; a superAdmin cannot demote themselves; every change is audited', { skip: process.env.DB_BACKEND === 'supabase' && 'the email invite is Firebase-only: on Supabase staff are added by phone (staffauth.test.js)' }, async () => {
  const { store, env } = createMockEnv();
  store.authUsers = [{ email: 'boss@x.com', localId: 'boss' }, { email: 'door@x.com', localId: 'door1' }];
  const post = async (token, body) => { const r = await worker.fetch(new Request('https://api.test/api/admin/set-role', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), env); return { status: r.status, data: await r.json() }; };
  const mgr = await idToken({ role: 'manager' }, { uid: 'mgr' });
  assert.equal((await post(mgr, { email: 'door@x.com', role: 'superAdmin' })).status, 403, 'manager cannot grant superAdmin');
  assert.equal((await post(mgr, { email: 'mgr@x.com', role: 'superAdmin' })).status, 403, 'manager cannot raise themselves');
  const boss = await idToken({ role: 'superAdmin', admin: true }, { uid: 'boss' });
  const self = await post(boss, { email: 'boss@x.com', role: 'manager' });
  assert.equal(self.status, 400); assert.match(self.data.error, /your own/i);
  assert.equal(store.claimUpdates, undefined, 'no claim written for the refused changes');
  assert.equal((await post(boss, { email: 'door@x.com', role: 'doorStaff' })).status, 200);
  assert.deepEqual(store.claims.door1, { role: 'doorStaff', admin: false }, 'admin:true only comes with superAdmin');
  // (Giving someone a role also makes them a member: that's audited separately, as MEMBER_ADDED.)
  const logs = store.list('audit_logs').map(d => d.fields).filter(l => l.action === 'ROLE_SET');
  assert.equal(logs.length, 1); assert.equal(logs[0].action, 'ROLE_SET'); assert.equal(logs[0].actorUid, 'boss'); assert.equal(logs[0].targetUid, 'door1');
});

test('organiser: door and overview only for their own nights', async () => {
  const { store, env } = createMockEnv(); seed(store);
  store.seed('tickets', 'a'.repeat(64), { eventId: 'e1', eventName: 'Night', customerName: 'Ama', status: 'valid', admitCount: 1 });
  const org = await idToken({ role: 'organiser' }, { uid: 'org-1' });
  const res = await worker.fetch(new Request('https://api.test/api/checkin', { method: 'POST', headers: { Authorization: `Bearer ${org}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'a'.repeat(64), eventId: 'e1' }) }), env);
  const d = await res.json();
  assert.equal(d.valid, false); assert.equal(d.code, 'forbidden');
  assert.equal(store.get('tickets', 'a'.repeat(64)).fields.status, 'valid', 'not admitted');
  const ov = await (await worker.fetch(new Request('https://api.test/api/admin/organiser/overview', { headers: { Authorization: `Bearer ${org}` } }), env)).json();
  assert.equal(JSON.stringify(ov).includes('"e1"'), false, 'another organiser’s night is not listed');
});

test('a night can only be handed to a real organiser account; the organiser list hides nothing else', async () => {
  const { store, env } = createMockEnv();
  store.seed('users', 'org-1', { email: 'promoter@x.com', role: 'organiser' });
  store.seed('users', 'door-1', { email: 'door@x.com', role: 'doorStaff' });
  const token = await idToken({ role: 'media' });
  const post = async body => (await worker.fetch(new Request('https://api.test/api/admin/events', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ name: 'N', date: '2099-01-01T22:00:00Z', ...body }) }), env)).status;
  assert.equal(await post({ organiserId: 'org-1' }), 200);
  assert.equal(await post({ organiserId: 'door-1' }), 400, 'not an organiser');
  assert.equal(await post({ organiserId: 'made-up' }), 400);
  assert.equal(await post({ organiserId: '' }), 200, 'club night');
  const r = await worker.fetch(new Request('https://api.test/api/admin/organisers', { headers: { Authorization: `Bearer ${token}` } }), env);
  assert.deepEqual((await r.json()).organisers, [{ uid: 'org-1', name: '', email: 'promoter@x.com', phoneLast4: '' }]);
  // Organisers added by phone show by name and phone; removed ones aren't offered or accepted.
  store.seed('users', 'org-2', { name: 'Kwame Events', phone: '0241112222', role: 'organiser' });
  store.seed('users', 'org-old', { name: 'Gone Promoter', phone: '0249998888', role: 'organiser', removed: true });
  const list = (await (await worker.fetch(new Request('https://api.test/api/admin/organisers', { headers: { Authorization: `Bearer ${token}` } }), env)).json()).organisers;
  assert.deepEqual(list.map(o => o.uid), ['org-2', 'org-1']);
  assert.equal(list[0].phoneLast4, '2222');
  assert.equal(await post({ organiserId: 'org-old' }), 400, 'a removed organiser can’t be given a night');
});
