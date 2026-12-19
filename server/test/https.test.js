import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import tls from 'node:tls';
import { Accounts } from '../src/shared/accounts.js';
import { makeAuthority, makeCertificate } from '../src/shared/certificates.js';
import { ConfigError, parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { createApp } from '../src/web/app.js';
import { HttpsDoor, ownCertificate } from '../src/web/https.js';
import { ADMIN, cleanup, freePort, settings, startDatabase, tempDir, waitFor } from './helpers.js';

const DAY = 86_400_000;
const NAMES = ['nvr.example.test', '127.0.0.1'];
const quiet = { info() {}, warn() {}, error() {} };

test('other computers need a certificate in the settings, and real names', () => {
  const read = (web) => parseConfig(JSON.stringify(settings({ web })), 'C:\\x\\app.json').web.network;
  assert.throws(() => read({ host: '0.0.0.0' }), ConfigError);
  assert.throws(() => read({ network: { names: NAMES } }), /certificate/);
  for (const names of [[], ['https://nvr'], ['nvr:8443'], ['*'], ['a b'], ['-x'], ['nvr/'], ['']]) assert.throws(() => read({ network: { names, certificate: 'own' } }), /names/, JSON.stringify(names));
  for (const certificate of ['none', {}, { cert: 'x' }, { pfx: 'x', key: 'y' }, false]) assert.throws(() => read({ network: { names: NAMES, certificate } }), /certificate/, JSON.stringify(certificate));
  assert.deepEqual(read({ network: { names: ['NVR.example.TEST'], certificate: 'own' } }), { host: '0.0.0.0', port: 8443, names: ['nvr.example.test'], certificate: 'own' });
  const database = (d) => parseConfig(JSON.stringify({ ...settings(), database: d }), 'C:\\x\\app.json').database;
  assert.throws(() => database({ uri: 'mongodb://127.0.0.1/x', own: { mongod: 'x' } }), ConfigError);
});

test('the own authority is kept, renewed in time, and made again only for other names', async (t) => {
  const dir = tempDir(t);
  const read = (n) => readFileSync(path.join(dir, 'certificate', n), 'utf8');
  const now = Date.now();
  await ownCertificate(dir, NAMES, now);
  const [authority, cert] = [read('authority.crt'), read('server.crt')];
  const x = new X509Certificate(cert);
  assert.ok(x.checkHost(NAMES[0]) && x.checkIP(NAMES[1]) && x.verify(new X509Certificate(authority).publicKey));
  await ownCertificate(dir, NAMES, now + 700 * DAY);
  assert.equal(read('server.crt'), cert);
  await ownCertificate(dir, NAMES, now + 770 * DAY);
  assert.notEqual(read('server.crt'), cert, 'two months before its end');
  assert.equal(read('authority.crt'), authority, 'nobody has to install anything again');
  await ownCertificate(dir, [NAMES[0]], now);
  assert.equal(read('authority.crt'), authority, 'fewer names need no new one');
  await ownCertificate(dir, [...NAMES, 'other.example.test'], now);
  assert.notEqual(read('authority.crt'), authority);
});

describe('Archivon over HTTPS', () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  let mongo; let count = 0;
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase(suite); });

  async function create(t, certificate = 'own') {
    const dir = tempDir(t);
    const c = { dir, port: await freePort(), file: (n) => path.join(dir, n) };
    const config = parseConfig(JSON.stringify(settings({ web: { network: { host: '127.0.0.1', port: c.port, names: NAMES, certificate } } })), path.join(dir, 'app.json'));
    const db = new Database(mongo.uri(`https${count += 1}`));
    cleanup(t, () => db.close());
    await db.ready();
    c.accounts = new Accounts(db, { cost: 4 });
    await c.accounts.addUser({ ...ADMIN, role: 'administrator' });
    const app = createApp({ basePath: '/', accounts: c.accounts, db, config, getState: () => ({ parts: [], reports: {} }), log: quiet });
    c.open = async () => { c.door = new HttpsDoor({ network: config.web.network, dataDir: dir, app, log: quiet, everyMs: 50 }); await c.door.start(); };
    cleanup(t, () => c.door?.stop());
    /** Asks as a browser does that trusts `ca`. */
    c.ask = (p, { ca = readFileSync(c.file('certificate/authority.crt')), host = `${NAMES[0]}:${c.port}`, name = NAMES[0], method = 'GET', headers = {}, body, ...more } = {}) => new Promise((resolve, reject) => {
      const req = https.request({ host: '127.0.0.1', port: c.port, path: `/${p}`, method, servername: name, ca, agent: false, headers: { host, ...headers }, checkServerIdentity: (_, cert) => tls.checkServerIdentity(name, cert), ...more }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text, protocol: res.socket.getProtocol(), ends: res.socket.getPeerCertificate().valid_to }));
      });
      req.on('error', reject);
      req.end(body);
    });
    return c;
  }

  test('a browser that knows the authority signs in, and the cookie is only for HTTPS', async (t) => {
    const c = await create(t);
    await c.open();
    const r = await c.ask('health');
    assert.deepEqual([r.status, r.protocol], [200, 'TLSv1.3']);
    const post = (headers = {}) => c.ask('api/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1', ...headers }, body: JSON.stringify(ADMIN) });
    const signedIn = await post({ origin: `https://${NAMES[0]}:${c.port}` });
    assert.equal(signedIn.status, 200);
    const [cookie] = signedIn.headers['set-cookie'];
    assert.match(cookie, /^__Secure-archivon_sid=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Strict; Secure$/);
    assert.equal((await c.ask('api/me', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
    assert.equal((await c.ask('api/me', { headers: { cookie: cookie.split(';')[0].replace('__Secure-', '') } })).status, 401, 'a cookie that came without HTTPS does not count');
    for (const origin of [`http://${NAMES[0]}:${c.port}`, 'https://example.com', 'null']) assert.equal((await post({ origin })).status, 403, origin);
  });

  test('only the names it was set up for are answered, and a stranger is told by the browser', async (t) => {
    const c = await create(t);
    await c.open();
    for (const host of [NAMES[0], `${NAMES[0].toUpperCase()}:${c.port}`, '127.0.0.1', 'localhost']) assert.equal((await c.ask('health', { host })).status, 200, host);
    for (const host of ['example.com', `${NAMES[0]}.example.com`, `x${NAMES[0]}`, 'x', '192.0.2.7']) assert.notEqual((await c.ask('health', { host }).catch(() => ({ status: 0 }))).status, 200, host);
    await assert.rejects(c.ask('health', { ca: [] }), /certificate/i);
    await assert.rejects(c.ask('health', { name: 'other.example.test' }), /altnames/i);
    // The authority can't vouch for another website, whoever has its key.
    const read = (n) => readFileSync(c.file(`certificate/${n}`), 'utf8');
    const foreign = makeCertificate({ authority: { cert: read('authority.crt'), key: read('authority.key') }, names: ['bank.example.com'] });
    const port = await freePort();
    const fake = https.createServer(foreign, (_, res) => res.end('x'));
    await new Promise((resolve) => { fake.listen(port, '127.0.0.1', resolve); });
    cleanup(t, () => { fake.closeAllConnections(); fake.close(); });
    await assert.rejects(c.ask('', { port, name: 'bank.example.com' }), /permitted subtree/i);
  });

  test('old encryption and open connections get no answer', async (t) => {
    const c = await create(t);
    await c.open();
    for (const v of ['TLSv1.1', 'TLSv1.2']) await assert.rejects(c.ask('health', { minVersion: 'TLSv1', maxVersion: v, ciphers: 'ALL:@SECLEVEL=0' }), v);
    await assert.rejects(fetch(`http://127.0.0.1:${c.port}/health`));
  });

  test('a new certificate counts without a restart, and a bad one changes nothing', async (t) => {
    const c = await create(t, { cert: 'my.crt', key: 'my.key' });
    const authority = makeAuthority({ names: NAMES, title: 'mine' });
    const put = ({ cert, key }) => { writeFileSync(c.file('my.crt'), cert); writeFileSync(c.file('my.key'), key); };
    await c.open();
    assert.deepEqual([c.door.status().problem, c.door.port], ['file', null], 'without a certificate nothing is open');
    put(makeCertificate({ authority, names: NAMES, days: 100 }));
    await waitFor('the door', () => c.door.status().problem === null && c.door.port);
    const ask = () => c.ask('health', { ca: authority.cert });
    const { ends } = await ask();
    assert.equal(Math.round((c.door.status().validTo - Date.now()) / DAY), 100);

    put({ ...makeCertificate({ authority, names: NAMES, days: 200 }), key: makeCertificate({ authority, names: NAMES }).key });
    await waitFor('the mistake', () => c.door.status().problem === 'invalid');
    assert.equal((await ask()).ends, ends, 'the old one is still used');
    put(makeCertificate({ authority, names: NAMES, days: 200 }));
    await waitFor('the new one', () => c.door.status().problem === null && c.door.status().validTo > Date.now() + 150 * DAY);
    assert.notEqual((await ask()).ends, ends);
    put(makeCertificate({ authority, names: ['nvr.example.test'], days: 200 }));
    await waitFor('the missing name', () => c.door.status().problem === 'name');
    rmSync(c.file('my.key'));
    await waitFor('the missing file', () => c.door.status().problem === 'file');
    assert.equal((await ask()).status, 200);
    assert.equal(c.door.status(Date.now() + 300 * DAY).problem, 'file');
  });

  test('a certificate that has ended is named, and one in a PFX file works', async (t) => {
    const c = await create(t, { pfx: 'my.pfx', passphrase: 'made-up' }); // clean-ok: made-up
    const authority = makeAuthority({ names: NAMES, title: 'mine' });
    const openssl = 'C:/Program Files/Git/mingw64/bin/openssl.exe';
    if (!existsSync(openssl)) { t.skip('OpenSSL is needed to make a PFX file'); return; }
    const { cert, key } = makeCertificate({ authority, names: NAMES, days: 5 });
    writeFileSync(c.file('a.crt'), cert); writeFileSync(c.file('a.key'), key);
    const { execFileSync } = await import('node:child_process');
    execFileSync(openssl, ['pkcs12', '-export', '-in', c.file('a.crt'), '-inkey', c.file('a.key'), '-out', c.file('my.pfx'), '-passout', 'pass:made-up']);
    writeFileSync(c.file('ca.crt'), authority.cert);
    assert.match(execFileSync(openssl, ['verify', '-x509_strict', '-CAfile', c.file('ca.crt'), '-verify_hostname', NAMES[0], c.file('a.crt')]).toString(), /OK/);
    await c.open();
    assert.equal((await c.ask('health', { ca: authority.cert })).status, 200);
    assert.equal(Math.round((c.door.status().validTo - Date.now()) / DAY), 5);
    assert.equal(c.door.status(Date.now() + 6 * DAY).problem, 'ended');
  });

  test('a port that is in use is named, and tried again', async (t) => {
    const c = await create(t);
    const other = https.createServer(makeCertificate({ authority: makeAuthority({ names: NAMES, title: 'x' }), names: NAMES }));
    await new Promise((resolve) => { other.listen(c.port, '127.0.0.1', resolve); });
    await c.open();
    assert.equal(c.door.status().problem, 'port');
    await new Promise((resolve) => { other.close(resolve); });
    await waitFor('the port', () => c.door.status().problem === null);
    assert.equal((await c.ask('health')).status, 200);
  });
});

test('its own certificate is accepted for names, for addresses, and for both in any order', async (t) => {
  for (const names of [['127.0.0.1'], ['127.0.0.1', '192.0.2.7'], ['127.0.0.1', 'nvr.example.test'], ['nvr.example.test', '127.0.0.1'], ['nvr.example.test']]) {
    const files = await ownCertificate(tempDir(t), names);
    const server = https.createServer({ cert: readFileSync(files.cert), key: readFileSync(files.key) }, (_, res) => res.end('ok')).listen(0, '127.0.0.1');
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    await new Promise((resolve) => { server.once('listening', resolve); });
    const ca = readFileSync(path.join(path.dirname(files.cert), 'authority.crt'));
    for (const name of names.filter((n) => n !== '192.0.2.7')) {
      const status = await new Promise((resolve) => { https.get({ host: '127.0.0.1', port: server.address().port, ca, agent: false, ...(name === '127.0.0.1' ? {} : { servername: name }) }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', (e) => resolve(e.message)); });
      assert.equal(status, 200, `${name} of ${names}`);
    }
  }
});
