// The website's look (Dec 2026): Media saves colours, fonts, corners and grain from Site settings;
// the Worker keeps only safe, readable values; a blank look is the club's original.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockEnv, idToken } from './mock-firestore.js';
import worker from '../src/index.js';
import { cleanTheme, themeVars, fontsHref, contrast, THEME_DEFAULTS } from '../../public/lib/theme.js';

const call = async (env, method, path, token, body) => {
  const r = await worker.fetch(new Request(`https://api.test${path}`, { method, headers: { Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, data: await r.json() };
};

test('Media saves a website look; the public settings serve it; a blank look resets it', async () => {
  const { store, env } = createMockEnv();
  const token = await idToken({ role: 'media' });
  const look = { background: '#FFFFFF', text: '#111111', accent: '#ffcc00', highlight: '#00aa88', headingFont: 'Bebas Neue', bodyFont: 'Poppins', corners: 'round', grain: false };
  const r = await call(env, 'POST', '/api/admin/settings', token, { theme: look });
  assert.equal(r.status, 200, r.data.error);
  assert.deepEqual(store.get('settings', 'site').fields.theme, { ...look, background: '#ffffff' });
  const pub = await worker.fetch(new Request('https://api.test/api/settings'), env).then(x => x.json());
  assert.equal(pub.settings.theme.headingFont, 'Bebas Neue');
  assert.equal((await call(env, 'POST', '/api/admin/settings', token, { theme: null })).status, 200);
  assert.equal(store.get('settings', 'site').fields.theme, null);
});

test('an unreadable or unsafe look is refused; unknown fonts and corners fall back to the original', async () => {
  const { env } = createMockEnv();
  const token = await idToken({ role: 'media' });
  for (const bad of [{ background: '#000000', text: '#111111' }, { accent: 'red' }, { text: 'url(javascript:1)' }, { background: '#000000;}body{x' }, 'dark', [1]])
    assert.equal((await call(env, 'POST', '/api/admin/settings', token, { theme: bad })).status, 400, JSON.stringify(bad));
  const t = cleanTheme({ headingFont: 'Comic Sans</style>', bodyFont: 'x', corners: 'blob', grain: 'yes' }).theme;
  assert.equal(t.headingFont, 'Anton'); assert.equal(t.bodyFont, 'Archivo'); assert.equal(t.corners, 'square'); assert.equal(t.grain, false);
});

test('door staff and the Event manager still cannot change the website look', async () => {
  const { env } = createMockEnv();
  for (const role of ['doorStaff', 'eventManager', 'director', 'finance'])
    assert.equal((await call(env, 'POST', '/api/admin/settings', await idToken({ role }), { theme: { accent: '#00ff00' } })).status, 403, role);
});

test('the original look overrides nothing; button and accent text stay readable whatever the accent', () => {
  assert.deepEqual(themeVars(null), {});
  assert.deepEqual(themeVars(THEME_DEFAULTS), {});
  assert.equal(fontsHref(null), '');
  for (const accent of ['#ffff00', '#00ff00', '#ffffff', '#000000', '#e0245e']) {
    for (const [background, text] of [['#0d0a09', '#f3ead9'], ['#ffffff', '#111111']]) {
      const v = themeVars({ background, text, accent });
      assert.ok(contrast(v['--crimson-btn'] || '#b8114a', '#ffffff') >= 4.5, `button ${accent} on ${background}`);
      const ink3 = v['--ink-3'] || '#221a16';
      assert.ok(contrast(v['--crimson-text'] || '#e84a79', ink3) >= 4.5, `accent text ${accent} on ${background}`);
    }
  }
  const light = themeVars({ background: '#ffffff', text: '#111111' });
  assert.equal(light['color-scheme'], 'light');
  assert.ok(contrast(light['--muted'], light['--ink-3']) >= 4.5, 'grey text stays readable');
  assert.match(fontsHref({ headingFont: 'Bebas Neue', bodyFont: 'DM Sans' }), /^https:\/\/fonts\.googleapis\.com\/css2\?family=Bebas\+Neue&family=DM\+Sans:wght@400;600;700&display=swap$/);
});

test('Media can list the nights it adds and edits (its Nights page said Forbidden)', async () => {
  const { store, env } = createMockEnv();
  store.seed('events', 'e1', { name: 'Fri', date: '2099-01-01T22:00:00Z', visibility: 'public', active: true });
  const r = await call(env, 'GET', '/api/admin/events', await idToken({ role: 'media' }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.events.map(e => e.id), ['e1']);
});
