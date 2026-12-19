import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { PERMISSIONS } from '../src/shared/permissions.js';
import { LiveSettings } from '../src/shared/settings.js';
import { createApp } from '../src/web/app.js';
import { checkLogo } from '../src/web/brand.js';
import { cleanup, settings, signIn, startDatabase, tempDir } from './helpers.js';

const PASSWORD = 'made-up-for-tests'; // clean-ok: only for tests

/** A PNG with these dimensions and nothing in it. */
export function png(w, h) {
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc(10))), chunk('IEND', Buffer.alloc(0))]);
}

test('a logo is judged by its content', () => {
  const svg = (inside, more = '') => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"${more}>${inside}</svg>`);
  assert.equal(checkLogo(png(256, 256)), 'png');
  assert.equal(checkLogo(svg('<circle r="4" fill="url(#a)"/><use href="#b"/><style>.a{fill:red}</style>')), 'svg');
  assert.equal(checkLogo(Buffer.from(`\uFEFF<?xml version="1.0"?>\n<!-- made by hand -->\n${svg('<path d="M0 0"/>')}\n`)), 'svg');
  assert.equal(checkLogo(readFileSync(path.join(import.meta.dirname, '..', '..', 'brand', 'logo.svg'))), 'svg');
  const refused = {
    'logo-size': [Buffer.alloc(0), Buffer.alloc(513 * 1024, 1)],
    'logo-type': [Buffer.from('hello'), Buffer.from('<html><svg></svg></html>'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]), png(64, 64).subarray(0, 60), Buffer.from('<svg>'), Buffer.from('MZ\u0000')],
    'logo-dimensions': [png(16, 16), png(5000, 5000), png(4_000_000_000, 4_000_000_000)],
    'logo-square': [png(200, 100)],
    'logo-active': [svg('<script>alert(1)</script>'), svg('', ' onload="x()"'), svg('<a/onclick=x()>'), svg('<image href="https://example.com/a.png"/>'), svg('<image xlink:href="//example.com/a"/>'), svg('<style>@import "x"</style>'), svg('<rect fill="url(https://example.com/x)"/>'),
      svg('<foreignObject/>'), svg('<a href="javascript:x"/>'), svg('<a href="&#106;avascript:x"/>'), svg('<svg:script/>'), svg('<set attributeName="href"/>'), svg('<image href="data:image/svg+xml;base64,AA"/>'), Buffer.from('<!DOCTYPE svg [<!ENTITY a "b">]><svg></svg>')],
  };
  for (const [code, list] of Object.entries(refused)) for (const data of list) assert.throws(() => checkLogo(data), (e) => e.code === code || (code === 'logo-active' && e.code === 'logo-type'), `${code}: ${data.toString('latin1', 0, 120)}`);
});

test('settings count at once in a running program, and a mistake changes nothing', async (t) => {
  const dir = tempDir(t);
  const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
  const errors = [];
  const live = new LiveSettings({ config, log: { error: (m) => errors.push(m) } });
  const file = path.join(dir, 'settings.json');
  await live.check();
  assert.equal(config.access.idleHours, 12);
  writeFileSync(file, '{"idleHours": 2, "logLevel": "debug"}'); await live.check();
  assert.deepEqual([config.access.idleHours, config.logs.level, config.storage.checkHours], [2, 'debug', 6]);
  for (const bad of ['{', '{"idleHours": -1}', '{"port": 1}', '[]', 'null']) { writeFileSync(file, bad); await live.check(); assert.equal(config.access.idleHours, 2, bad); }
  assert.equal(errors.length, 5);
  writeFileSync(file, '{}'); await live.check();
  assert.deepEqual([config.access.idleHours, config.logs.level], [12, 'info'], 'the values of app.json count again');
});

describe('administration', { concurrency: 4 }, () => {
  let mongo;
  let count = 0;
  const undo = [];
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase({ after: (fn) => undo.push(fn) }); });

  async function create(t) {
    const dir = tempDir(t);
    const db = new Database(mongo.uri(`m${count += 1}`));
    cleanup(t, () => db.close());
    const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
    const c = { dir, db, config, errors: [], accounts: new Accounts(db, { cost: 4 }) };
    await db.ready();
    const app = createApp({ basePath: '/', accounts: c.accounts, db, config, getState: () => ({ parts: [], reports: {} }), log: { error: (e) => c.errors.push(e) } });
    const server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s))); });
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    c.url = `http://127.0.0.1:${server.address().port}/`;
    /** Adds a user and returns functions that ask as this user. */
    c.as = async (username, role) => {
      await c.accounts.addUser({ username, password: PASSWORD, role });
      const cookie = await signIn(c.url, { username, password: PASSWORD });
      const answer = async (res) => ({ status: res.status, ...(await res.json()) });
      return {
        get: async (p) => answer(await fetch(c.url + p, { headers: { cookie } })),
        post: async (p, body = {}) => answer(await fetch(c.url + p, { method: 'POST', headers: { cookie, 'x-archivon': '1', 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) })),
      };
    };
    c.admin = await c.as('admin', 'administrator');
    return c;
  }

  test('users are managed, and the last administrator stays', async (t) => {
    const c = await create(t);
    const add = { username: 'Dana', name: 'Dana L', password: PASSWORD, role: 'user' };
    assert.equal((await c.admin.post('api/users/add', add)).status, 200);
    assert.equal((await c.admin.post('api/users/add', add)).error, 'username-taken');
    assert.equal((await c.admin.post('api/users/add', { ...add, username: 'x', password: 'short' })).error, 'password-short'); // clean-ok: only for tests
    const { users } = await c.admin.get('api/users');
    assert.deepEqual(users.map((u) => [u.username, u.role, u.disabled]), [['admin', 'administrator', false], ['dana', 'user', false]]);
    assert.ok(!JSON.stringify(users).includes('$2') && !('hash' in users[0]));
    const dana = await signIn(c.url, { username: 'dana', password: PASSWORD });
    await c.admin.post('api/users/sign-out', { username: 'dana' });
    assert.equal((await fetch(`${c.url}api/me`, { headers: { cookie: dana } })).status, 401);
    await c.admin.post('api/users/change', { username: 'dana', disabled: true });
    await assert.rejects(signIn(c.url, { username: 'dana', password: PASSWORD }));
    assert.equal((await c.admin.post('api/users/change', { username: 'admin', role: 'user' })).error, 'not-yourself');
    // Two administrators who disable each other at the same moment
    const second = await c.as('second', 'administrator');
    const both = await Promise.all([c.admin.post('api/users/change', { username: 'second', disabled: true }), second.post('api/users/change', { username: 'admin', disabled: true })]);
    assert.ok(both.some((r) => r.status !== 200));
    assert.ok(await c.db.users.countDocuments({ role: 'administrator', disabled: false }) >= 1);
  });

  test('nobody can get more than they have, in any combination', async (t) => {
    const c = await create(t);
    const role = async (name, permissions, groups = null) => { await c.admin.post('api/roles/save', { name, permissions, groups }); return (await c.admin.get('api/roles')).roles.find((r) => r.name === name).id; };
    const manager = await role('Manager', ['users.view', 'users.manage', 'roles.manage', 'playback.view'], ['north']);
    const small = await role('Small', ['playback.view'], ['north']);
    const wide = await role('Wide', ['playback.view'], null);
    const more = await role('More', ['playback.view', 'storage.view'], ['north']);
    const m = await c.as('manager', manager);
    await c.accounts.addUser({ username: 'strong', password: PASSWORD, role: 'superuser' });
    assert.equal((await m.post('api/users/add', { username: 'ok', password: PASSWORD, role: small })).status, 200);
    for (const r of [wide, more, 'administrator', 'superuser', 'user']) {
      assert.equal((await m.post('api/users/add', { username: 'bad', password: PASSWORD, role: r })).error, 'more-than-own', r);
      assert.equal((await m.post('api/users/change', { username: 'ok', role: r })).error, 'more-than-own', r);
    }
    for (const username of ['admin', 'strong']) {
      for (const [p, body] of [['change', { username, disabled: true }], ['change', { username, role: small }], ['password', { username, password: PASSWORD }], ['sign-out', { username }]]) {
        assert.equal((await m.post(`api/users/${p}`, body)).error, 'more-than-own', `${p} ${username}`);
      }
    }
    assert.equal((await m.post('api/users/change', { username: 'manager', role: small })).error, 'not-yourself');
    // "roles.manage" alone is not enough, or one could widen the own role.
    assert.equal((await m.post('api/roles/save', { id: manager, name: 'Manager', permissions: PERMISSIONS, groups: null })).error, 'not-allowed');
    assert.equal((await m.post('api/roles/save', { name: 'New', permissions: PERMISSIONS, groups: null })).error, 'not-allowed');
    assert.equal((await m.post('api/roles/remove', { id: small })).error, 'not-allowed');
    assert.equal(await c.db.users.countDocuments(), 4);
  });

  test('roles are checked, and one that is used stays', async (t) => {
    const c = await create(t);
    assert.equal((await c.admin.post('api/roles/save', { id: 'administrator', name: 'x', permissions: [], groups: null })).error, 'administrator-fixed');
    for (const bad of [{ name: '', permissions: [], groups: null }, { name: 'x', permissions: ['all'], groups: null }, { name: 'x', permissions: 'playback.view', groups: null }, { name: 'x', permissions: [], groups: [5] }, { name: 'x', permissions: [] }]) {
      assert.equal((await c.admin.post('api/roles/save', bad)).error, 'bad-role', JSON.stringify(bad));
    }
    await c.admin.post('api/roles/save', { name: 'Guards', permissions: ['playback.view'], groups: ['north'] });
    const { id } = (await c.admin.get('api/roles')).roles.find((r) => r.name === 'Guards');
    await c.accounts.addUser({ username: 'guard', password: PASSWORD, role: id });
    assert.equal((await c.admin.post('api/roles/remove', { id })).error, 'role-in-use');
    await c.admin.post('api/users/change', { username: 'guard', role: 'user' });
    assert.equal((await c.admin.post('api/roles/remove', { id })).status, 200);
    assert.equal((await c.admin.post('api/roles/remove', { id: 'user' })).error, 'role-built-in');
  });

  test('settings are saved with a history, and two changes at once are noticed', async (t) => {
    const c = await create(t);
    const { version, values } = await c.admin.get('api/settings');
    assert.equal(values.idleHours, 12);
    const bad = await c.admin.post('api/settings/save', { version, values: { idleHours: 0, logLevel: 'loud' } });
    assert.deepEqual([bad.status, bad.error, bad.issues.map((i) => i.field).sort()], [400, 'mistakes', ['idleHours', 'logLevel']]);
    for (const field of ['port', 'ffmpegDir', 'uri', '__proto__x']) assert.equal((await c.admin.post('api/settings/save', { version, values: { [field]: 1 } })).error, 'mistakes', field);
    assert.ok(!existsSync(path.join(c.dir, 'settings.json')));
    const saved = await c.admin.post('api/settings/save', { version, values: { idleHours: 3 } });
    assert.equal(saved.status, 200);
    assert.equal((await c.admin.post('api/settings/save', { version, values: { idleHours: 9 } })).error, 'changed-meanwhile');
    await c.admin.post('api/settings/save', { version: saved.version, values: { idleHours: 4, minFreeGb: 10 } });
    // Somebody edits the file by hand
    writeFileSync(path.join(c.dir, 'settings.json'), '{ "idleHours": 5 }');
    const now = await c.admin.get('api/settings');
    const { changes } = await c.admin.get('api/settings/history');
    assert.deepEqual(changes.map((x) => [x.username, x.outside]), [[null, true], ['admin', false], ['admin', false]]);
    assert.deepEqual(changes[1].changes[0].fields, [{ field: 'idleHours', before: 3, after: 4 }, { field: 'minFreeGb', before: null, after: 10 }]);
    assert.equal((await c.admin.post('api/settings/bring-back', { id: changes[2].id, version: now.version })).status, 200);
    assert.deepEqual(JSON.parse(readFileSync(path.join(c.dir, 'settings.json'), 'utf8')), { idleHours: 3 });
    writeFileSync(path.join(c.dir, 'settings.json'), '{ broken');
    const broken = await c.admin.get('api/settings');
    assert.equal(broken.broken, true);
    assert.equal((await c.admin.post('api/settings/save', { version: broken.version, values: { idleHours: 9 } })).error, 'file-broken');
    assert.equal(readFileSync(path.join(c.dir, 'settings.json'), 'utf8'), '{ broken', 'a file with a mistake is not overwritten');
  });

  test('name and logo are changed and put back, and survive damage', async (t) => {
    const c = await create(t);
    const look = async () => (await fetch(`${c.url}api/brand`)).json();
    const logo = async () => { const r = await fetch(`${c.url}logo`); return [r.status, r.headers.get('content-type').split(';')[0], Buffer.from(await r.arrayBuffer()), r.headers.get('content-security-policy')]; };
    assert.deepEqual((await look()).name.en, 'Archivon');
    assert.equal((await c.admin.post('api/branding/name', { he: 'x'.repeat(31), en: '' })).error, 'brand-name');
    assert.equal((await c.admin.post('api/branding/name', { he: 'a\u202Eb', en: '' })).error, 'brand-name');
    await c.admin.post('api/branding/name', { he: 'מערכת  הקלטות', en: '' });
    assert.deepEqual((await look()).name, { he: 'מערכת הקלטות', en: 'Archivon' });
    const picture = png(128, 128);
    assert.equal((await c.admin.post('api/branding/logo', Buffer.from('<svg onload="x"></svg>'))).error, 'logo-active');
    assert.equal((await c.admin.post('api/branding/logo', Buffer.alloc(600 * 1024))).status, 413);
    assert.equal((await c.admin.post('api/branding/logo', picture)).status, 200);
    const [status, type, data, csp] = await logo();
    assert.deepEqual([status, type, data.equals(picture)], [200, 'image/png', true]);
    assert.match(csp, /sandbox/);
    assert.notEqual((await look()).logo, 'standard');
    assert.deepEqual(readdirSync(path.join(c.dir, 'branding')).sort(), ['brand.json', 'logo.png']);
    await c.admin.post('api/branding/standard-logo');
    assert.equal((await logo())[1], 'image/svg+xml');
    assert.equal((await look()).name.he, 'מערכת הקלטות', 'the name stays');
    // A damaged file must not keep anybody from signing in.
    writeFileSync(path.join(c.dir, 'branding', 'brand.json'), '{"logo":{"type":"../../app","version":"1"}');
    const again = createApp({ basePath: '/', accounts: c.accounts, db: c.db, config: c.config, getState: () => ({ parts: [], reports: {} }), log: { error() {} } });
    const server = await new Promise((resolve) => { const s = again.listen(0, '127.0.0.1', () => resolve(s)); });
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    assert.equal((await (await fetch(`http://127.0.0.1:${server.address().port}/api/brand`)).json()).name.en, 'Archivon');
  });

  test('the audit log can be searched', async (t) => {
    const c = await create(t);
    await c.as('dana', 'user');
    await c.admin.post('api/users/change', { username: 'dana', disabled: true });
    const all = (await c.admin.get('api/audit')).entries;
    assert.ok(all.length >= 4 && all[0].action === 'user-changed');
    assert.ok(all.every((e) => !('actor' in e) && !('expiresAt' in e)));
    assert.deepEqual((await c.admin.get('api/audit?who=DANA')).entries.map((e) => e.action), ['sign-in']);
    assert.ok((await c.admin.get('api/audit?action=user-added')).entries.length >= 2);
    assert.equal((await c.admin.get(`api/audit?before=${all[0].id}`)).entries[0].id, all[1].id);
    assert.equal((await c.admin.get(`api/audit?from=${Date.now() + 5000}`)).entries.length, 0);
    for (const q of ['who[$ne]=x', 'action[$ne]=x', 'before[$gt]=', 'from=x']) assert.equal((await c.admin.get(`api/audit?${q}`)).status, 200, q);
    assert.deepEqual(c.errors, []);
  });
});
