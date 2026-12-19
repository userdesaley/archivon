import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import bcrypt from 'bcryptjs';
import { AccountError, Accounts, normalName } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { FIRST_ROLES, PERMISSIONS } from '../src/shared/permissions.js';
import { createApp } from '../src/web/app.js';
import { routes } from '../src/web/routes.js';
import { cleanup, settings, signIn, startDatabase, tempDir } from './helpers.js';

const PASSWORD = 'made-up-for-tests'; // clean-ok: only for tests
const MINUTE = 60_000;
const code = (c) => (e) => e instanceof AccountError && e.code === c;

describe('accounts and access', { concurrency: 4 }, () => {
  let mongo;
  let count = 0;
  const undo = [];
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase({ after: (fn) => undo.push(fn) }); });

  /** Accounts with a clock that we turn ourselves. */
  async function create(t) {
    const db = new Database(mongo.uri(`a${count += 1}`));
    cleanup(t, () => db.close());
    const c = { db, now: Date.now() };
    c.accounts = new Accounts(db, { now: () => c.now, cost: 8 });
    c.sign = (username, password = PASSWORD, ip = '192.0.2.1') => c.accounts.signIn({ username, password, ip });
    await c.accounts.addUser({ username: 'Admin', password: PASSWORD, role: 'administrator' });
    return c;
  }
  async function serve(t, c, over = {}) {
    const log = { errors: [], error(e) { this.errors.push(e); } };
    const config = parseConfig(JSON.stringify({ ...settings(), ...over }), path.join(tempDir(t), 'app.json'));
    const app = createApp({ basePath: config.web.basePath, accounts: c.accounts, db: c.db, config, getState: () => ({ parts: [], reports: {} }), log });
    const server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s))); });
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    return { url: `http://127.0.0.1:${server.address().port}${config.web.basePath}`, log, app };
  }
  const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1', ...headers }, body: JSON.stringify(body) });

  test('every address has a rule, and it is kept for nobody, each role, and a role with nothing', async (t) => {
    const c = await create(t);
    const { url } = await serve(t, c);
    await c.accounts.addRole({ id: 'nothing', name: 'Nothing', permissions: [] });
    const cookies = {};
    const roles = [...FIRST_ROLES, { _id: 'nothing', permissions: [] }];
    for (const r of roles) {
      await c.accounts.addUser({ username: `u-${r._id}`, password: PASSWORD, role: r._id });
      cookies[r._id] = await signIn(url, { username: `u-${r._id}`, password: PASSWORD });
    }
    const all = routes({ brand: {}, documents: {}, alerts: {} });
    assert.equal(new Set(all.map((r) => `${r.method} ${r.path}`)).size, all.length, 'an address exists twice');
    assert.ok(all.length >= 8);
    const open = all.filter((r) => r.access === 'public').map((r) => r.path).sort();
    assert.deepEqual(open, ['/api/brand', '/api/sign-in', '/health'], 'a new public address must be added here on purpose');
    const ask = async (r, cookie) => {
      const stop = new AbortController();
      const res = await fetch(url + r.path.slice(1).replace(/:\w+/g, '000000000000000000000000'), { method: r.method, signal: stop.signal, headers: { ...(cookie ? { cookie } : {}), 'x-archivon': '1', 'content-type': 'application/json' }, ...(r.method === 'post' ? { body: '{}' } : {}) });
      stop.abort();
      return res.status;
    };
    for (const r of all) {
      assert.ok(['public', 'signed-in', ...PERMISSIONS].includes(r.access), `${r.path}: ${r.access}`);
      if (r.access === 'public' || r.path === '/api/sign-out') continue;
      assert.equal(await ask(r), 401, r.path);
      assert.equal(await ask(r, `archivon_sid=${'x'.repeat(43)}`), 401, r.path);
      for (const role of roles) {
        const allowed = r.access === 'signed-in' || role.permissions.includes(r.access);
        const status = await ask(r, cookies[role._id]);
        assert.equal(status === 403, !allowed, `${r.path} as ${role._id}: ${status}`);
        assert.notEqual(status, 401, `${r.path} as ${role._id}`);
      }
    }
    assert.equal((await fetch(`${url}api/nothing-here`)).status, 404);
  });

  test('signing in gives a cookie that scripts and other websites can not use', async (t) => {
    const c = await create(t);
    const { url } = await serve(t, c, settings({ web: { basePath: '/nvr/' } }));
    const res = await post(`${url}api/sign-in`, { username: ' ADMIN ', password: PASSWORD });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /; Path=\/nvr\/; .*HttpOnly; SameSite=Strict$/);
    const text = await res.text();
    assert.ok(!text.includes(cookie.slice(13, 56)) && !text.includes('$2'), 'the answer holds no key and no hash');
    const me = await (await fetch(`${url}api/me`, { headers: { cookie } })).json();
    assert.equal(me.user.username, 'admin');
    assert.equal((await post(`${url}api/sign-out`, {}, { cookie })).status, 200);
    assert.equal((await fetch(`${url}api/me`, { headers: { cookie } })).status, 401);
    assert.deepEqual(await c.db.sessions.countDocuments(), 0);
  });

  test('requests from other websites are refused', async (t) => {
    const c = await create(t);
    const { url } = await serve(t, c);
    const login = { username: 'admin', password: PASSWORD };
    for (const headers of [{ 'x-archivon': '' }, { origin: 'http://evil.example.com' }, { origin: 'null' }, { origin: url.replace('http', 'https').slice(0, -1) }]) {
      assert.equal((await post(`${url}api/sign-in`, login, headers)).status, 403, JSON.stringify(headers));
    }
    assert.equal((await post(`${url}api/sign-in`, login, { origin: url.slice(0, -1) })).status, 200);
    // A foreign name that points to this computer. fetch does not let us send it, so it is sent by hand.
    const { port } = new URL(url);
    const status = await new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: '/api/brand', headers: { host: `evil.example.com:${port}` } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject); });
    assert.equal(status, 421);
    const res = await fetch(`${url}api/brand`);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal((await fetch(`${url}api/sign-in`, { method: 'POST', headers: { 'x-archivon': '1', 'content-type': 'application/json' }, body: '{' })).status, 400);
    assert.equal((await post(`${url}api/sign-in`, { username: 'x'.repeat(300_000) })).status, 413);
    for (const username of [{ $ne: null }, ['admin'], 5, null]) assert.equal((await post(`${url}api/sign-in`, { username, password: PASSWORD })).status, 400);
  });

  test('guessing is slowed down by name, longer each time, also after a restart and for many tries at once', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 5; i += 1) await assert.rejects(c.sign('admin', `wrong-${i}`), code('wrong-login'));
    await assert.rejects(c.sign('admin'), (e) => code('too-many-tries')(e) && e.waitS === 60, 'even the right password must wait');
    await assert.rejects(c.sign('admin', PASSWORD, '192.0.2.9'), code('too-many-tries'), 'another computer does not help');
    const restarted = new Accounts(c.db, { now: () => c.now });
    await assert.rejects(restarted.signIn({ username: 'admin', password: PASSWORD, ip: '192.0.2.1' }), code('too-many-tries'));
    c.now += MINUTE;
    await assert.rejects(c.sign('admin', 'wrong'), code('wrong-login'));
    await assert.rejects(c.sign('admin'), (e) => e.waitS === 120);
    c.now += 2 * MINUTE;
    await c.sign('admin');
    await assert.rejects(c.sign('admin', 'wrong'), code('wrong-login'));
    await c.sign('admin');

    await c.accounts.addUser({ username: 'second', password: PASSWORD, role: 'user' });
    const burst = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => c.sign('second', `burst-${i}`, '192.0.2.3')));
    assert.equal(burst.filter((r) => r.reason.code === 'wrong-login').length, 5, 'only five passwords were looked at');

    // A shift change: everybody has the right password.
    await c.accounts.addUser({ username: 'third', password: PASSWORD, role: 'user' });
    const shift = await Promise.allSettled(Array.from({ length: 40 }, () => c.sign('third', PASSWORD, '192.0.2.5')));
    assert.deepEqual(shift.filter((r) => r.status === 'rejected').map((r) => r.reason.code), []);
  });

  test('guessing many names from one computer is slowed down too, and unknown names behave like known ones', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 20; i += 1) await assert.rejects(c.sign(`name${i}`, 'wrong'), code('wrong-login'));
    await assert.rejects(c.sign('admin'), code('too-many-tries'));
    await c.sign('admin', PASSWORD, '192.0.2.2');
    const time = async (name) => { const s = performance.now(); await c.sign(name, 'wrong', '192.0.2.4').catch(() => {}); return performance.now() - s; };
    const [known, unknown] = [await time('admin'), await time('nobody')];
    assert.ok(unknown > known / 3 && unknown < known * 3, `${known} ms and ${unknown} ms`);
  });

  test('a session ends after 12 hours without use, after 7 days, and when the user is disabled or gets a new password', async (t) => {
    const c = await create(t);
    const HOUR = 60 * MINUTE;
    const { token } = await c.sign('admin');
    for (let i = 0; i < 15; i += 1) { c.now += 11 * HOUR; assert.ok(await c.accounts.session(token), `after ${(i + 1) * 11} hours`); }
    c.now += 4 * HOUR;
    assert.equal(await c.accounts.session(token), null, 'seven days');
    const second = (await c.sign('admin')).token;
    c.now += 12 * HOUR;
    assert.equal(await c.accounts.session(second), null, 'twelve hours');

    await c.accounts.addUser({ username: 'eve', password: PASSWORD, role: 'user' });
    const eve = (await c.sign('eve')).token;
    await c.accounts.setPassword('eve', 'another-made-up-one');
    assert.equal(await c.accounts.session(eve), null);
    await assert.rejects(c.sign('eve'), code('wrong-login'));
    const again = (await c.sign('eve', 'another-made-up-one')).token;
    await c.accounts.changeUser('eve', { disabled: true });
    assert.equal(await c.accounts.session(again), null);
    await assert.rejects(c.sign('eve', 'another-made-up-one'), code('wrong-login'));
    for (const bad of ['', 'x', undefined, {}, 'ä'.repeat(43)]) assert.equal(await c.accounts.session(bad), null);
  });

  test('the own password needs the old one, and passwords have limits', async (t) => {
    const c = await create(t);
    const { user } = await c.sign('admin');
    await assert.rejects(c.accounts.changeOwnPassword(user, { before: 'wrong', after: 'long-enough-1' }), code('wrong-password'));
    await assert.rejects(c.accounts.changeOwnPassword(user, { before: PASSWORD, after: 'short' }), code('password-short'));
    await assert.rejects(c.accounts.changeOwnPassword(user, { before: PASSWORD, after: 'x'.repeat(73) }), code('password-long'));
    await assert.rejects(c.accounts.changeOwnPassword(user, { before: PASSWORD, after: 'ש'.repeat(37) }), code('password-long'));
    await c.accounts.changeOwnPassword(user, { before: PASSWORD, after: 'סיסמה ארוכה מאוד' });
    await c.sign('admin', 'סיסמה ארוכה מאוד');
  });

  test('the last active administrator can not be lost', async (t) => {
    const c = await create(t);
    for (const change of [{ role: 'user' }, { disabled: true }]) await assert.rejects(c.accounts.changeUser('admin', change), code('last-administrator'));
    await c.accounts.addUser({ username: 'two', password: PASSWORD, role: 'administrator' });
    await c.accounts.changeUser('admin', { disabled: true });
    await assert.rejects(c.accounts.changeUser('two', { role: 'superuser' }), code('last-administrator'));
    await assert.rejects(c.accounts.setGroups('administrator', ['x']), code('administrator-fixed'));
    for (const [field, value, expected] of [['username', '', 'bad-username'], ['username', 'a b', 'bad-username'], ['username', 'TWO', 'username-taken'], ['role', 'king', 'no-such-role']]) {
      await assert.rejects(c.accounts.addUser({ username: 'new', password: PASSWORD, role: 'user', [field]: value }), code(expected));
    }
  });

  test('passwords made by the old PHP system are accepted', async (t) => {
    const c = await create(t);
    // PHP writes $2y$ where others write $2b$. The method is the same.
    const hash = (await bcrypt.hash(PASSWORD, 10)).replace(/^\$2b\$/, '$2y$');
    await c.db.users.updateOne({ username: 'admin' }, { $set: { hash } });
    await c.sign('admin');
  });

  test('a signed-in user keeps the status page while the database is down, and nobody can sign in', async (t) => {
    const own = await startDatabase(t);
    const db = new Database(own.uri('x'));
    cleanup(t, () => db.close());
    const c = { db, accounts: new Accounts(db, { cost: 8 }) };
    await c.accounts.addUser({ username: 'admin', password: PASSWORD, role: 'administrator' });
    const { url, log } = await serve(t, c);
    const cookie = await signIn(url, { username: 'admin', password: PASSWORD });
    await own.stop();
    assert.equal((await fetch(`${url}api/status`, { headers: { cookie } })).status, 200);
    await new Promise((resolve) => { setTimeout(resolve, 3500); });   // longer than the cache
    assert.equal((await fetch(`${url}api/status`, { headers: { cookie } })).status, 200);
    const res = await post(`${url}api/sign-in`, { username: 'admin', password: PASSWORD });
    assert.deepEqual([res.status, await res.json()], [503, { error: 'database' }]);
    assert.deepEqual(log.errors, []);
  });

  test('the audit log tells what happened, without any password', async (t) => {
    const c = await create(t);
    const { token } = await c.sign('admin');
    await c.sign('admin', 'secret-wrong-one').catch(() => {});
    await c.accounts.setPassword('admin', 'secret-new-one');
    await c.accounts.signOut(token, '192.0.2.1');
    const entries = await c.accounts.lastAudit();
    const text = JSON.stringify(entries) + JSON.stringify(await c.db.sessions.find().toArray());
    for (const s of [PASSWORD, 'secret', '$2', token]) assert.ok(!text.includes(s), s);
    const actions = entries.map((e) => e.action);
    for (const a of ['user-added', 'sign-in', 'sign-in-failed', 'password-changed']) assert.ok(actions.includes(a), a);
    assert.equal(normalName(' Ａdmin '), 'ａdmin');
  });

  test('the users command adds the first administrator and shows no password', async (t) => {
    const dir = tempDir(t);
    const file = path.join(dir, 'app.json');
    const uri = mongo.uri('command');
    writeFileSync(file, JSON.stringify({ ...settings(), database: { uri } }));
    const run = async (args, input = '', node = []) => {
      const child = spawn(process.execPath, [...node, path.join(import.meta.dirname, '..', 'src', 'tools', 'users.js'), ...args], { windowsHide: true, env: { ...process.env, ARCHIVON_CONFIG: file, ARCHIVON_DATABASE: '' } });
      let out = '';
      child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
      child.stdin.end(input);
      const [exit] = await once(child, 'exit');
      return { out, exit };
    };
    const first = await run(['add', 'boss'], 'one-made-up-pass\ndifferent-pass\nmade-up-for-boss\nmade-up-for-boss\n');
    assert.equal(first.exit, 0, first.out);
    assert.match(first.out, /Added boss as administrator/);
    assert.ok(!first.out.includes('made-up'), first.out);
    // At a terminal every key is shown while typing, except for a password.
    const typed = await run(['add'], 'typed-name\ruser\rhidden-made-up\rhidden-made-up\r', ['--import', new URL('fixtures/like-a-terminal.js', import.meta.url).href]);
    assert.equal(typed.exit, 0, typed.out);
    assert.match(typed.out, /typed-name[\s\S]*user[\s\S]*Added typed-name as user/);
    assert.ok(!/hidden|made-up/.test(typed.out), JSON.stringify(typed.out));
    assert.match((await run(['add', 'kid', 'user'], 'short\nshort\n')).out, /at least 10/);
    assert.equal((await run(['add', 'kid', 'user'], 'made-up-for-kid\nmade-up-for-kid\n')).exit, 0);
    assert.equal((await run(['groups', 'user', 'north,south'])).exit, 0);
    assert.match((await run(['list'])).out, /boss\s+administrator\s+active[\s\S]*kid\s+user[\s\S]*north, south/);
    const last = await run(['disable', 'boss']);
    assert.deepEqual([last.exit, /last active administrator/.test(last.out)], [1, true]);
    assert.match((await run(['audit'])).out, /user-added.*kid/);
    const db = new Database(uri);
    cleanup(t, () => db.close());
    assert.ok((await new Accounts(db).signIn({ username: 'boss', password: 'made-up-for-boss', ip: 'x' })).token); // clean-ok: only for tests
    assert.doesNotMatch(readFileSync(file, 'utf8'), /made-up/);
  });
});
