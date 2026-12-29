// www.memoriesnightclub.com goes to memoriesnightclub.com; nothing else is redirected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const env = { PUBLIC_SITE_URL: 'https://memoriesnightclub.com', ALLOWED_ORIGINS: 'https://memoriesnightclub.com' };
const get = url => worker.fetch(new Request(url), env);

test('www goes to the main address, keeping the page and its query', async () => {
  for (const path of ['/', '/nights.html', '/ticket.html?id=abc&t=x%20y', '//evil.example/x']) {
    const r = await get(`https://www.memoriesnightclub.com${path}`);
    assert.equal(r.status, 301);
    assert.equal(r.headers.get('location'), `https://memoriesnightclub.com${path}`);
    assert.equal(new URL(r.headers.get('location')).hostname, 'memoriesnightclub.com');
  }
});

test('the API host and look-alike hosts are not redirected', async () => {
  for (const host of ['memories-paystack-verify.diamondj04102026.workers.dev', 'www.example.com', 'memoriesnightclub.com']) {
    const r = await get(`https://${host}/nowhere`);
    assert.notEqual(r.status, 301, host);
    assert.equal(r.headers.get('location'), null);
  }
});
