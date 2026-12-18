import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { I18N_DIR } from '../src/shared/paths.js';
import { createApp } from '../src/web/app.js';
import { cleanup } from './helpers.js';

async function serve(t, options) {
  const app = createApp({ basePath: '/', getParts: () => [], log: { error() {} }, ...options });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s)));
  });
  cleanup(t, () => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('the page, its files and its protection headers are served', async (t) => {
  const url = await serve(t);
  for (const [file, type] of Object.entries({
    '/': 'text/html', '/status.js': 'text/javascript', '/status.css': 'text/css',
    '/logo.svg': 'image/svg+xml', '/i18n/he.json': 'application/json', '/brand.json': 'application/json',
  })) {
    const res = await fetch(url + file);
    assert.equal(res.status, 200, file);
    assert.ok(res.headers.get('content-type').startsWith(type), file);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
  }
});

test('files outside the public folder can not be reached', async (t) => {
  const url = await serve(t);
  for (const p of ['/app.js', '/../app.js', '/%2e%2e/app.js', '/..%5capp.js', '/i18n/..%2f..%2fpackage.json', '/i18n/%2e%2e%5cbrand%5cbrand.json', '/%E0%A4%A']) {
    const res = await fetch(url + p);
    assert.ok(res.status === 404 || res.status === 400 || res.status === 403, `${p}: ${res.status}`);
    assert.ok(!(await res.text()).includes(import.meta.dirname.slice(0, 12)), 'the answer shows a folder of the server');
  }
});

test('health says when a part is down and when it is tried again', async (t) => {
  let parts = [];
  const url = await serve(t, { getParts: () => parts });
  const health = async () => (await fetch(`${url}/health`)).json();
  assert.equal((await health()).status, 'degraded');
  const good = { name: 'web', state: 'running', pid: 1, restarts: 0, nextTryAt: null };
  parts = [good];
  assert.equal((await health()).status, 'ok');
  parts = [good, { name: 'recorder', state: 'restarting', pid: null, restarts: 3, nextTryAt: Date.now() + 5000 }];
  const h = await health();
  assert.equal(h.status, 'degraded');
  assert.ok(h.parts[1].nextTryInMs > 4000 && h.parts[1].nextTryInMs <= 5000);
});

test('it works under another base path, with relative addresses in the page', async (t) => {
  const url = await serve(t, { basePath: '/nvr/' });
  assert.equal((await fetch(`${url}/nvr/health`)).status, 200);
  assert.equal((await fetch(`${url}/health`)).status, 404);
  const html = await (await fetch(`${url}/nvr/`)).text();
  assert.doesNotMatch(html, /(?:src|href)="(?:\/|https?:)/);
});

test('Hebrew and English have the same texts, and no product name is fixed in them', () => {
  const read = (f) => JSON.parse(readFileSync(path.join(I18N_DIR, f), 'utf8'));
  const [he, en] = [read('he.json'), read('en.json')];
  assert.deepEqual(Object.keys(he), Object.keys(en));
  assert.doesNotMatch(Object.values({ ...he, ...en }).join(' ') + Object.values(he).join(' '), /archivon|ארכיבון/i);
});
