import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MongoClient } from 'mongodb';
import { decodeTable } from '../../ui/src/lib/decode.js';
import { tryFolder } from '../src/mover/try-folder.js';
import { tryCamera } from '../src/recorder/try.js';
import { Accounts } from '../src/shared/accounts.js';
import { Database } from '../src/shared/database.js';
import { suggestSlug } from '../src/shared/slug.js';
import { camerasFrom, readCsv } from '../src/web/csv.js';
import { redact } from '../src/web/diagnostics.js';
import { FFMPEG, ADMIN, camera, cleanup, freeUdpPort, isAlive, makeVideo, send, signIn, startArchivon, startDatabase, tempDir, waitFor } from './helpers.js';
import { webCamera, withLogin } from './made-up-cameras.js';

const FOLDER = '00000000-0000-4000-8000-0000000000aa';

test('folder names are suggested from the name', () => {
  assert.equal(suggestSlug('שער צפוני'), 'shar-tzponi');
  assert.equal(suggestSlug('Gate №4 – North', ['gate-4-north']), 'gate-4-north-2');
  for (const name of ['', '!!', '日本', undefined]) assert.equal(suggestSlug(name), 'camera');
  assert.equal(suggestSlug('CON'), 'con-2');
  assert.match(suggestSlug('ש'.repeat(200)), /^[a-z]{1,34}$/);
});

test('tables from Excel are understood', () => {
  assert.deepEqual(readCsv('a,b\r\n"x ""1"", y",2\r\n\r\n"two\nlines",3').map((r) => [r.line, r.fields]), [[1, ['a', 'b']], [2, ['x "1", y', '2']], [4, ['two\nlines', '3']]]);
  const text = 'שם;כתובת;יציאה;קבוצות;קול\r\nשער צפוני;239.1.2.3;5000;"north;gates";כן\r\n'; // clean-ok: a made-up multicast address
  const bytes1255 = Buffer.from([...text].map((c) => (c >= 'א' && c <= 'ת' ? c.charCodeAt(0) - 0x5D0 + 0xE0 : c.charCodeAt(0))));
  for (const bytes of [Buffer.from(text), Buffer.from(`\uFEFF${text}`), bytes1255, Buffer.from(`\uFEFF${text}`, 'utf16le')]) {
    const { cameras, missing, unknownColumns } = camerasFrom(decodeTable(bytes));
    assert.deepEqual([missing, unknownColumns], [[], []]);
    assert.deepEqual(cameras, [{ line: 2, camera: { name: 'שער צפוני', slug: '', protocol: 'udp-multicast', address: '239.1.2.3', port: 5000, groups: ['north', 'gates'], audio: true, enabled: true } }]); // clean-ok: a made-up multicast address
  }
  assert.deepEqual(camerasFrom('name,colour\nx,red').missing, ['address', 'port']);
  assert.deepEqual(camerasFrom('name,colour\nx,red').unknownColumns, ['colour']);
});

test('private things are taken out of a report, and the rest stays', () => {
  const text = redact('at 12:30:05 v8.2.1 dana.l Danas udp://10.1.2.3:5000 fe80::1:2:3:4 mongodb://u:p@h/db C:\\Users\\someone\\x דנה ודנה 2026-12-19T12:00:00.000Z', ['dana.l', 'דנה']); // clean-ok: made-up
  assert.equal(text, 'at 12:30:05 v8.2.1 [user] Danas udp://[address]:5000 [address] [database] C:\\Users\\[user]\\x [user] ודנה 2026-12-19T12:00:00.000Z');
});

test('trying a folder leaves nothing behind and touches nothing else', async (t) => {
  const dir = tempDir(t);
  writeFileSync(path.join(dir, 'other.ts'), 'x');
  const who = { id: FOLDER, installation: 'i' };
  const ok = await tryFolder(dir, who);
  assert.deepEqual([ok.exists, ok.readable, ok.writable, ok.marker], [true, true, true, null]);
  assert.ok(ok.free > 0 && ok.total >= ok.free);
  assert.deepEqual(readdirSync(dir), ['other.ts']);
  writeFileSync(path.join(dir, '.nvr-location'), JSON.stringify({ installation: 'i', location: FOLDER }));
  assert.equal((await tryFolder(dir, who)).marker, 'own');
  assert.equal((await tryFolder(dir, { ...who, installation: 'j' })).marker, 'foreign');
  assert.deepEqual(await tryFolder(path.join(dir, 'no', 'such'), who), { exists: false, readable: false, writable: false, total: null, free: null, marker: null, canBeMade: true });
  assert.ok(!existsSync(path.join(dir, 'no')));
});

test('trying a camera ends in time and leaves no FFmpeg behind', { concurrency: 2 }, async (t) => {
  const dir = tempDir(t);
  const video = await makeVideo(dir);
  await t.test('one that sends', async () => {
    const c = camera(await freeUdpPort());
    const stop = send(t, video, c);
    const r = await tryCamera(FFMPEG, { ...c, preset: 'lan' });
    await stop();
    assert.deepEqual([r.ok, r.codec, r.width, r.height, Math.round(r.fps), r.audio], [true, 'h264', 320, 180, 25, null]);
    assert.ok(r.mbps > 0.05 && r.mbps < 3, String(r.mbps));
  });
  await t.test('one that sends nothing, one that sends rubbish, and one that is given up', async () => {
    const begin = Date.now();
    assert.deepEqual(await tryCamera(FFMPEG, { ...camera(await freeUdpPort()), preset: 'lan' }), { ok: false, cause: 'no-data' });
    assert.ok(Date.now() - begin < 12_000);
    assert.equal((await tryCamera(FFMPEG, { ...camera(5000), protocol: 'udp-multicast', address: '239.1.2.3', networkCard: '192.0.2.77', preset: 'lan' })).cause, 'network-card'); // clean-ok: made-up addresses
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 500);
    const again = Date.now();
    assert.equal((await tryCamera(FFMPEG, { ...camera(await freeUdpPort()), preset: 'wan' }, { signal: abort.signal })).ok, false);
    assert.ok(Date.now() - again < 5_000);
  });
});

test('a program that is killed while saving leaves the old or the new file, never half of one', async (t) => {
  const dir = tempDir(t);
  const script = path.join(dir, 'save.mjs');
  const file = path.join(dir, 'list.json');
  writeFileSync(script, `import { writeWhole } from ${JSON.stringify(new URL('../src/shared/write-whole.js', import.meta.url).href)};
    for (let i = 0; ; i += 1) { await writeWhole(${JSON.stringify(file)}, JSON.stringify(Array(20000).fill(i))); if (i === 3) process.send('going'); }`);
  for (let k = 0; k < 8; k += 1) {
    const child = fork(script);
    const gone = once(child, 'exit');
    await once(child, 'message');
    await new Promise((resolve) => { setTimeout(resolve, 5 + k * 7); });
    child.kill('SIGKILL');
    await gone;
    const list = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(list.length === 20000 && list.every((x) => x === list[0]));
  }
});

describe('cameras and storage folders on the screen', () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  const c = {};
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    c.dir = tempDir(suite);
    const video = await makeVideo(c.dir);
    c.first = [];
    for (const groups of [['north'], ['south']]) c.first.push(camera(await freeUdpPort(), { groups }));
    for (const x of c.first) send(suite, video, x);
    const uri = (await startDatabase(suite)).uri('devices');
    c.uri = uri;
    c.root = path.join(c.dir, 'recordings');
    c.app = await startArchivon(suite, c.dir, c.first, { database: uri, locations: [{ id: FOLDER, name: 'Main', root: c.root, default: true }] });
    c.db = new Database(uri);
    cleanup(suite, () => c.db.close());
    const accounts = new Accounts(c.db);
    c.as = async (user) => {
      const cookie = await signIn(c.app.url, user);
      const ask = async (p, options) => { const r = await fetch(c.app.url + p, options); if (r.status === 500) console.log(readdirSync(path.join(c.dir, 'logs')).filter((f) => f.startsWith('web')).map((f) => readFileSync(path.join(c.dir, 'logs', f), 'utf8').split('\n').filter((l) => l.includes('err')).at(-1)).join()); return { status: r.status, ...(await r.json()) }; };
      return { get: (p) => ask(p, { headers: { cookie } }), post: (p, body = {}) => ask(p, { method: 'POST', headers: { cookie, 'x-archivon': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }) };
    };
    c.admin = await c.as(ADMIN);
    await accounts.addRole({ id: 'north', name: 'North', permissions: ['sources.view', 'sources.manage', 'sources.restart', 'storage.view'], groups: ['north'] });
    await accounts.addUser({ username: 'limited', password: ADMIN.password, role: 'north' });
    c.limited = await c.as({ ...ADMIN, username: 'limited' });
    c.video = video;
    c.pids = async () => Object.fromEntries((await c.app.health()).recording.cameras.map((x) => [x.id, x.pid]));
    await waitFor('both to record', async () => (await c.app.health())?.recording.cameras.every((x) => x.fps > 0), 60_000);
  });
  const fresh = async (over = {}) => ({ name: 'New one', protocol: 'udp-unicast', address: '127.0.0.1', port: await freeUdpPort(), groups: [], ...over });

  test('one camera is added, changed, restarted and removed, and the others go on', async () => {
    const before = await c.pids();
    const { version } = await c.admin.get('api/sources');
    const added = await c.admin.post('api/sources/save', { version, camera: await fresh({ name: 'מצלמה חדשה' }) });
    assert.equal(added.status, 200);
    await waitFor('the new one to start', async () => (await c.pids())[added.id]);
    let list = await c.admin.get('api/sources');
    const mine = () => list.cameras.find((x) => x.id === added.id);
    assert.equal(mine().slug, 'mtzlmh-hdshh');
    const { status: _, ...entry } = mine();
    void _;
    const changed = await c.admin.post('api/sources/save', { version: list.version, camera: { ...entry, name: 'Other', enabled: false } });
    assert.equal(changed.status, 200);
    await waitFor('it to be off', async () => (await c.app.health()).recording.cameras.find((x) => x.id === added.id)?.state === 'off', 20_000);
    assert.equal((await c.admin.post('api/sources/restart', { id: added.id })).error, 'not-recording');
    assert.equal((await c.admin.post('api/sources/restart', { id: c.first[0].id })).status, 200);
    await waitFor('a new FFmpeg', async () => { const p = (await c.pids())[c.first[0].id]; return p && p !== before[c.first[0].id]; });
    list = await c.admin.get('api/sources');
    assert.equal((await c.admin.post('api/sources/remove', { id: added.id, version: list.version })).status, 200);
    await waitFor('it to be gone', async () => !((added.id) in await c.pids()));
    assert.equal((await c.pids())[c.first[1].id], before[c.first[1].id], 'the other camera was not touched');
    const { changes } = await c.admin.get('api/sources/history');
    assert.deepEqual(changes.map((x) => x.changes[0].what), ['removed', 'changed', 'added', 'added']);
    assert.equal(changes.at(-1).outside, true);
  });

  test('each mistake is named with its field, and nothing is saved', async () => {
    const file = readFileSync(path.join(c.dir, 'sources.json'), 'utf8');
    const { version } = await c.admin.get('api/sources');
    const [first] = c.first;
    for (const [over, want] of [
      [{ name: ' ' }, ['name invalid']], [{ port: 0 }, ['port invalid']], [{ port: '5' }, ['port invalid']], [{ address: '300.1.1.1' }, ['address invalid']], [{ address: 'x & calc' }, ['address invalid']],
      [{ protocol: 'srt' }, ['protocol invalid']], [{ slug: 'A b' }, ['slug invalid']], [{ slug: '../x' }, ['slug invalid']], [{ slug: first.slug }, ['slug duplicate']], [{ port: first.port }, ['port duplicate']],
      [{ groups: 'x' }, ['groups invalid']], [{ location: first.id }, ['location invalid']], [{ extra: 1 }, ['extra invalid']], [{ name: '', port: 99999 }, ['name invalid', 'port invalid']],
    ]) {
      const r = await c.admin.post('api/sources/save', { version, camera: await fresh(over) });
      assert.deepEqual([r.error, r.issues?.map((i) => `${i.field} ${i.code}`)], ['mistakes', want], JSON.stringify(over));
    }
    assert.deepEqual((await c.admin.post('api/sources/save', { version, camera: { ...first, slug: 'other' } })).issues, [{ field: 'slug', code: 'fixed' }]);
    assert.equal((await c.admin.post('api/sources/save', { version, camera: { ...first, id: FOLDER } })).status, 404);
    assert.equal((await c.admin.post('api/sources/save', { version })).error, 'mistakes');
    assert.equal(readFileSync(path.join(c.dir, 'sources.json'), 'utf8'), file);
  });

  test('two people at the same moment, and an old version that is not valid any more', async () => {
    const { version } = await c.admin.get('api/sources');
    const both = await Promise.all([1, 2].map(async (n) => c.admin.post('api/sources/save', { version, camera: await fresh({ slug: `both-${n}` }) })));
    assert.deepEqual(both.map((r) => r.error ?? 'saved').sort(), ['changed-meanwhile', 'saved']);
    const old = (await c.admin.get('api/sources/history')).changes.at(-1);
    const now = await c.admin.get('api/sources');
    const entry = await c.db.changes.findOne({ kind: 'cameras', outside: true });
    await c.db.changes.updateOne({ _id: entry._id }, { $set: { 'value.0.port': entry.value[1].port } });
    assert.equal((await c.admin.post('api/sources/bring-back', { id: old.id, version: now.version })).error, 'mistakes');
    await c.db.changes.updateOne({ _id: entry._id }, { $set: { value: entry.value } });
    assert.equal((await c.admin.post('api/sources/bring-back', { id: old.id, version: now.version })).status, 200);
    assert.deepEqual((await c.admin.get('api/sources')).cameras.map((x) => x.slug), c.first.map((x) => x.slug));
  });

  test('a user who is limited to groups sees and changes only those', async () => {
    const { cameras, version, groups } = await c.limited.get('api/sources');
    assert.deepEqual([cameras.map((x) => x.id), groups], [[c.first[0].id], ['north']]);
    const [{ status: _, ...own }] = cameras;
    void _;
    const foreign = c.first[1];
    for (const [p, body] of [['save', { camera: { ...foreign, name: 'x' } }], ['remove', { id: foreign.id }], ['restart', { id: foreign.id }]]) assert.equal((await c.limited.post(`api/sources/${p}`, { version, ...body })).status, 404, p);
    for (const g of [[], ['south'], ['north', 'south']]) {
      assert.deepEqual((await c.limited.post('api/sources/save', { version, camera: { ...own, groups: g } })).issues, [{ field: 'groups', code: 'own' }], g.join());
      assert.deepEqual((await c.limited.post('api/sources/save', { version, camera: await fresh({ groups: g }) })).issues, [{ field: 'groups', code: 'own' }], g.join());
    }
    assert.deepEqual((await c.limited.get('api/sources/history')).changes, []);
    assert.equal((await c.limited.post('api/sources/bring-back', { id: FOLDER, version })).status, 403);
    const text = `name,address,port,groups\na,127.0.0.1,${await freeUdpPort()},south`;
    assert.deepEqual((await c.limited.post('api/sources/import', { text, version, add: true })).lines[0].issues, [{ field: 'groups', code: 'own' }]);
    assert.deepEqual((await c.limited.post('api/sources/try', { camera: await fresh({ port: foreign.port }) })).issues, [{ field: 'port', code: 'duplicate' }]);
  });

  test('a camera is tried before it is saved', async (t) => {
    const x = camera(await freeUdpPort());
    send(t, c.video, x);
    const { id: _, slug: __, ...rest } = x;
    void _; void __;
    const r = await c.admin.post('api/sources/try', { camera: rest });
    assert.deepEqual([r.ok, r.codec, r.width], [true, 'h264', 320]);
    const pids = await c.pids();
    const known = await c.admin.post('api/sources/try', { camera: { ...c.first[1] } });
    assert.deepEqual([known.ok, known.known], [true, c.first[1].id]);
    assert.equal((await c.pids())[c.first[1].id], pids[c.first[1].id]);
    assert.deepEqual((await c.admin.post('api/sources/try', { camera: { ...rest, port: 0 } })).issues, [{ field: 'port', code: 'invalid' }]);
    assert.ok(isAlive(pids[c.first[1].id]));
  });

  test('a camera password goes in and never comes out', async (t) => {
    const password = 'Pä:ss@w/ord 7%'; // clean-ok: made-up
    const forms = [password, encodeURIComponent(password), 'ss@w', 'ss%40w', Buffer.from(`viewer7:${password}`).toString('base64')];
    const own = await webCamera(t, c.video, { user: 'viewer7', password });
    const other = await webCamera(t, c.video, { user: 'viewer7', password });
    const answers = [];
    const post = async (p, body) => { const r = await c.admin.post(p, body); answers.push(r); return r; };
    const list = async () => { const r = await c.admin.get('api/sources'); answers.push(r); return r; };
    await c.admin.post('api/settings/save', { version: (await c.admin.get('api/settings')).version, values: { logLevel: 'debug' } });

    // Pasted as one address
    const camera = { name: 'With login', protocol: 'http', url: withLogin(own.url, 'viewer7', password), groups: [] };
    assert.equal((await post('api/sources/try', { camera })).ok, true);
    assert.equal((await post('api/sources/try', { camera: { ...camera, url: withLogin(own.url, 'viewer7', 'no') } })).cause, 'login');
    const { id } = await post('api/sources/save', { version: (await list()).version, camera });
    const mine = async () => (await list()).cameras.find((x) => x.id === id);
    const saved = await mine();
    assert.deepEqual([saved.url, saved.user, saved.hasPassword], [own.url, 'viewer7', true]);
    await waitFor('it to record', async () => (await c.app.health()).recording.cameras.find((x) => x.id === id)?.lastDataMs < 3000, 30_000);

    // Without typing it again: the same computer may have it, another one may not.
    const change = async (over, more = {}) => post('api/sources/save', { version: (await list()).version, camera: { ...await mine(), ...over }, ...more });
    assert.equal((await post('api/sources/try', { camera: await mine() })).ok, true);
    const asked = other.asked;
    for (const url of [other.url, own.url.replace('http:', 'https:'), own.url.replace('127.0.0.1', 'localhost')]) {
      assert.deepEqual((await change({ url })).issues, [{ field: 'password', code: 'again' }], url);
      assert.deepEqual((await post('api/sources/try', { camera: { ...await mine(), url } })).issues, [{ field: 'password', code: 'again' }], url);
    }
    assert.equal(other.asked, asked);
    assert.equal((await change({ name: 'Renamed' })).status, 200);
    assert.equal((await change({}, { password: 'another one' })).status, 200);
    assert.equal((await change({}, { password })).status, 200);
    assert.deepEqual((await post('api/sources/save', { version: (await list()).version, camera: { name: 'x', protocol: 'rtsp', url: 'rtsp://cam.test/x', user: 'a', groups: [] } })).issues, [{ field: 'password', code: 'missing' }]);

    // A password in the end of the address
    const tail = `${new URL(own.url).origin}/live.ts?user=viewer7&password=${encodeURIComponent(password)}`;
    const second = await post('api/sources/save', { version: (await list()).version, camera: { name: 'Hidden end', protocol: 'http', url: tail, groups: [], enabled: false } });
    const hidden = (await list()).cameras.find((x) => x.id === second.id);
    assert.deepEqual([hidden.url, hidden.secretEnd], [`${new URL(own.url).origin}/`, true]);
    assert.equal((await post('api/sources/save', { version: (await list()).version, camera: { ...hidden, name: 'Hidden still' } })).status, 200);
    assert.equal((await list()).cameras.find((x) => x.id === second.id).secretEnd, true);

    const text = `name,address,user,password\nFrom a file,${new URL(own.url).origin}/other.ts,viewer7,${password}`;
    const preview = await post('api/sources/import', { text, version: (await list()).version });
    assert.deepEqual([preview.lines[0].issues, preview.lines[0].user], [[], 'viewer7']);
    assert.equal((await post('api/sources/import', { text, version: preview.version, add: true })).status, 200);
    assert.equal((await list()).cameras.find((x) => x.name === 'From a file').hasPassword, true);

    const { changes } = await c.admin.get('api/sources/history');
    assert.ok(changes.some((x) => x.changes[0].fields.length === 1 && x.changes[0].fields[0].field === 'password'), 'the history says that the password changed');
    answers.push(changes, await c.admin.get('api/audit'), await c.admin.get(`api/sources/details?id=${id}`), await c.admin.get('api/diagnostics'), await c.app.health());
    for (const name of (await c.admin.get('api/diagnostics')).logs) answers.push(await c.admin.get(`api/diagnostics/log?name=${name}`));
    const report = await (await fetch(`${c.app.url}api/diagnostics/report`, { headers: { cookie: await signIn(c.app.url, ADMIN) } })).text();
    assert.ok(!report.includes('viewer7'));
    answers.push(report);
    const places = { answers: JSON.stringify(answers) };
    const client = new MongoClient(c.uri);
    cleanup(t, () => client.close());
    for (const { name } of await client.db().listCollections().toArray()) places[`collection ${name}`] = JSON.stringify(await client.db().collection(name).find().toArray());
    for (const f of readdirSync(c.dir, { recursive: true, withFileTypes: true })) {
      const file = path.join(f.parentPath, f.name);
      if (f.isFile() && !f.name.endsWith('.ts') && !file.includes('mongo')) places[file] = readFileSync(file, 'utf8');
    }
    assert.ok(Object.keys(places).some((x) => x.endsWith('secrets.json')) && Object.keys(places).some((x) => x.includes('archivon-source-')));
    for (const [where, content] of Object.entries(places)) for (const f of [...forms, JSON.stringify(password).slice(1, -1)]) assert.ok(!content.includes(f), `${where} contains ${f}`);

    // After removing the camera its password is gone, and an old list brings back only the camera.
    const now = await list();
    assert.equal((await post('api/sources/remove', { id, version: now.version })).status, 200);
    const back = (await c.admin.get('api/sources/history')).changes[1];
    assert.equal((await post('api/sources/bring-back', { id: back.id, version: (await list()).version })).status, 200);
    assert.equal((await mine()).hasPassword, false);
    await waitFor('the camera to say so', async () => (await c.app.health()).recording.cameras.find((x) => x.id === id)?.cause === 'password-missing', 20_000);
    const first = (await c.admin.get('api/sources/history')).changes.at(-1);
    assert.equal((await post('api/sources/bring-back', { id: first.id, version: (await list()).version })).status, 200);
  });

  test('many cameras are imported after a preview', async () => {
    const ports = [];
    while (ports.length < 100) { const p = await freeUdpPort(); if (!ports.includes(p)) ports.push(p); }
    const row = (i, more = '') => `"מצלמה ""${i}"", בניין",127.0.0.1,${ports[i]},imported,לא${more}`;
    const text = ['שם,כתובת,פורט,קבוצות,פעיל', ...ports.slice(0, 98).map((_, i) => row(i)), `same,127.0.0.1,${ports[0]},x,לא`, 'bad,nowhere,99999999,x,לא'].join('\r\n');
    const { version } = await c.admin.get('api/sources');
    const preview = await c.admin.post('api/sources/import', { text, version });
    assert.equal(preview.lines.length, 100);
    assert.equal(preview.lines[0].name, 'מצלמה "0", בניין');
    assert.deepEqual(preview.lines.filter((l) => l.issues.length).map((l) => [l.line, l.issues.map((i) => `${i.field} ${i.code}`)]), [[100, ['port duplicate']], [101, ['address invalid', 'port invalid']]]);
    assert.equal((await c.admin.get('api/sources')).version, version, 'a preview changes nothing');
    const added = await c.admin.post('api/sources/import', { text, version, add: true });
    assert.equal(added.status, 200);
    const now = await c.admin.get('api/sources');
    assert.equal(now.cameras.length, 100);
    assert.equal(new Set(now.cameras.map((x) => x.slug)).size, 100);
    assert.ok((await c.admin.post('api/sources/import', { text, version: now.version })).lines.every((l) => l.issues.length));
    for (const [bad, code] of [['', 'csv-empty'], ['name,address,port\n', 'csv-empty'], ['name\nx', 'csv-columns']]) assert.equal((await c.admin.post('api/sources/import', { text: bad, version })).error, code);
    const { changes } = await c.admin.get('api/sources/history');
    assert.equal((await c.admin.post('api/sources/bring-back', { id: changes[1].id, version: now.version })).status, 200);
  });

  test('overview, camera details, logs and report show the truth, without private things in the report', async () => {
    const [one] = c.first;
    const now = Date.now();
    const entry = (i, over = {}) => ({ origin: `made-up/${i}`, sourceId: one.id, slug: one.slug, state: 'stored', startUtc: new Date(now - i * 60_000), endUtc: new Date(now - (i - 1) * 60_000), size: 1000, locationId: FOLDER, relPath: `made-up/${i}.ts`, folder: 'made-up', ...over });
    // Recorded for the minutes 70 to 11 before now, except ten in the middle; one file is damaged.
    await c.db.recordings.insertMany([...Array.from({ length: 60 }, (_, k) => k + 11).filter((i) => i < 30 || i >= 40).map((i) => entry(i)), entry(200, { state: 'quarantined', relPath: undefined })].map((e) => { if (!e.relPath) delete e.relPath; return e; }));
    const { hour } = await waitFor('new figures', async () => { const o = await c.admin.get('api/overview'); const x = o.hour.cameras.find((y) => y.id === one.id); return x?.files >= 40 && o; }, 40_000);
    const x = hour.cameras.find((y) => y.id === one.id);
    assert.ok(Math.abs(x.expected - 60) < 0.1 && x.minutes >= 40 && x.minutes < 55, JSON.stringify(x));
    assert.ok(hour.cameras.find((y) => y.id === c.first[1].id).expected < 60, 'a new camera is not blamed for the time before it existed');
    assert.deepEqual((await c.limited.get('api/sources/details?id=x')).status, 403);

    const d = await c.admin.get(`api/sources/details?id=${one.id}`);
    assert.equal(d.camera.port, one.port);
    assert.equal(d.day.damaged, 1);
    assert.ok(d.past.events.some((e) => e.what === 'recording'));
    assert.equal((await c.admin.get('api/sources/details?id=nothing')).status, 404);

    const { logs, versions, parts } = await c.admin.get('api/diagnostics');
    assert.ok(logs.includes('recorder') && logs.includes(`source-${one.slug}`));
    assert.match(versions.ffmpeg, /ffmpeg version/);
    assert.match(versions.mongodb, /^\d+\./);
    assert.equal(parts.length, 4);
    assert.ok((await c.admin.get('api/diagnostics/log?name=recorder')).lines.some((l) => l.text === 'started'));
    for (const bad of ['../app', 'nothing', '', '..%5C..%5Capp.json', 'recorder.1']) assert.equal((await c.admin.get(`api/diagnostics/log?name=${bad}`)).status, 404, bad);

    const cookie = await signIn(c.app.url, ADMIN);
    const res = await fetch(`${c.app.url}api/diagnostics/report`, { headers: { cookie } });
    const text = await res.text();
    assert.match(res.headers.get('content-disposition'), /attachment/);
    assert.ok(text.includes('=== log recorder') && text.includes(one.slug));
    assert.doesNotMatch(text, /127\.0\.0\.1|mongodb:\/\/|\badmin\b|limited|made-up-for-tests|\$2[aby]\$/i); // clean-ok: what the report must not contain
    const { username } = os.userInfo();
    assert.ok(!text.toLowerCase().includes(`users\\${username.toLowerCase()}`));
  });

  test('one part is restarted on request, and the others go on', async () => {
    const before = await c.app.health();
    const pid = (h, n) => h.parts.find((p) => p.name === n).pid;
    assert.equal((await c.admin.post('api/diagnostics/restart', { part: 'nothing' })).error, 'not-found');
    assert.equal((await c.limited.post('api/diagnostics/restart', { part: 'indexer' })).status, 403);
    for (const part of ['indexer', 'web']) {
      assert.equal((await c.admin.post('api/diagnostics/restart', { part })).status, 200, part);
      const now = await waitFor(`${part} to run again`, async () => { const h = await c.app.health(); return h?.status === 'ok' && pid(h, part) !== pid(before, part) && h; });
      assert.equal(now.parts.find((p) => p.name === part).restarts, 0, 'it is not counted as a failure');
      assert.equal(pid(now, 'recorder'), pid(before, 'recorder'));
    }
  });

  test('a network folder has a login: it is kept apart, never shown, and only for its own share', async () => {
    const PASSWORD = 'made-up NAS "only"'; // clean-ok: made-up
    const share = '\\\\localhost\\archivon-not-there'; // clean-ok: this computer itself
    const folder = { name: 'NAS', root: `\u202A${share}\\video`, login: 'archivon-nobody' };
    const version = async () => (await c.admin.get('api/locations')).version;
    const tried = await c.admin.post('api/locations/check', { root: folder.root, login: folder.login, password: PASSWORD });
    assert.deepEqual([tried.status, tried.writable, /^(?:login-|unreachable)/.test(tried.login)], [200, false, true], JSON.stringify(tried));
    assert.deepEqual((await c.admin.post('api/locations/save', { version: await version(), folder })).issues, [{ field: 'password', code: 'missing' }]);
    const { id } = await c.admin.post('api/locations/save', { version: await version(), folder, password: PASSWORD });
    const saved = async () => (await c.admin.get('api/locations')).folders.find((f) => f.id === id);
    assert.deepEqual([(await saved()).root, (await saved()).login, (await saved()).hasPassword], [`${share}\\video`, 'archivon-nobody', true]);
    await waitFor('the reason', async () => /^(?:login-|unreachable|no-rights)/.test((await saved()).status?.state));
    // Other changes keep it. Another share needs it again.
    const change = async (more, password) => c.admin.post('api/locations/save', { version: await version(), folder: { ...folder, id, ...more }, password });
    assert.equal((await change({ name: 'NAS 2' })).status, 200);
    assert.deepEqual((await change({ root: '\\\\other.example.test\\video' })).issues, [{ field: 'password', code: 'again' }]); // clean-ok: made-up
    assert.deepEqual((await c.admin.post('api/locations/check', { id, root: '\\\\other.example.test\\video', login: 'x' })).issues, [{ field: 'password', code: 'again' }]); // clean-ok: made-up
    const files = () => readdirSync(c.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(?:json|log)$/.test(f.name)).map((f) => path.join(f.parentPath, f.name));
    for (const f of files()) assert.ok(!readFileSync(f, 'utf8').includes('made-up NAS'), f);
    assert.ok(!JSON.stringify([await c.admin.get('api/locations'), await c.admin.get('api/locations/versions')]).includes('made-up NAS'));
    assert.ok(readFileSync(path.join(c.dir, 'folder-secrets.json'), 'utf8').includes(id));
    assert.equal((await c.admin.post('api/locations/remove', { id, version: await version() })).status, 200);
    assert.ok(!readFileSync(path.join(c.dir, 'folder-secrets.json'), 'utf8').includes(id));
  });

  test('storage folders are checked, added, compared and removed', async () => {
    let list = await c.admin.get('api/locations');
    assert.equal(list.folders[0].name, 'Main');
    const second = path.join(c.dir, 'second');
    mkdirSync(second);
    const check = await c.admin.post('api/locations/check', { root: second });
    assert.deepEqual([check.writable, check.marker], [true, null]);
    assert.deepEqual(readdirSync(second), []);
    for (const [root, code] of [['relative', 'invalid'], [c.root, 'overlap'], [path.join(c.root, 'in'), 'overlap'], [c.dir, 'overlap'], [5, 'invalid']]) {
      assert.deepEqual((await c.admin.post('api/locations/check', { root })).issues?.map((i) => `${i.field} ${i.code}`)[0], `root ${code}`, String(root));
    }
    const added = await c.admin.post('api/locations/save', { version: list.version, folder: { name: 'Second', root: second, default: true, cleanupDays: 14 } });
    assert.equal(added.status, 200);
    list = await waitFor('the folder', async () => { const l = await c.admin.get('api/locations'); return l.folders.length === 2 && l.folders.every((f) => f.status?.state === 'ok') && l; });
    assert.deepEqual(list.folders.map((f) => f.default), [false, true]);
    assert.deepEqual((await c.admin.post('api/locations/save', { version: list.version, folder: { name: '', root: 'x', cleanupDays: 0 } })).issues.map((i) => i.field).sort(), ['cleanupDays', 'name', 'root']);
    assert.equal((await c.admin.post('api/locations/remove', { id: added.id, version: list.version })).error, 'default-stays');
    assert.equal((await c.admin.post('api/locations/compare', { id: FOLDER })).status, 200);
    await waitFor('the comparison', async () => (await c.admin.get('api/locations')).folders[0].status.lastCheck);
    assert.equal((await c.admin.post('api/locations/confirm-missing', { id: FOLDER, token: 'x' })).error, 'numbers-changed');
    assert.equal((await c.admin.post('api/locations/save', { version: list.version, folder: { id: FOLDER, name: 'Main', root: c.root, default: true } })).status, 200);
    list = await c.admin.get('api/locations');
    // A minute may have ended while this folder was the default one. Then a real recording is in it, too.
    const inside = async () => { const r = await c.admin.get(`api/locations/contents?id=${added.id}`); assert.deepEqual([r.status, r.cameras], [200, 0]); return r.files; };
    const files = await inside();
    assert.equal(files, await c.db.recordings.countDocuments({ locationId: added.id, state: 'stored' }));
    await c.db.recordings.insertOne({ origin: 'made-up/inside', sourceId: c.first[0].id, slug: c.first[0].slug, state: 'stored', startUtc: new Date(0), endUtc: new Date(60_000), size: 1, locationId: added.id, relPath: 'inside.ts', folder: '' });
    assert.ok(await inside() > files);
    assert.equal((await c.admin.post('api/locations/remove', { id: added.id, version: list.version })).status, 200);
    assert.ok(existsSync(second), 'the folder itself stays');
    assert.equal((await c.limited.post('api/locations/check', { root: second })).status, 403);
  });
});
