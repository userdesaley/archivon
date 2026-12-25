import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { jump, nearest, spansOf, ticks } from '../../ui/src/lib/spans.js';
import { israel, momentsOf, rangeOf } from '../../ui/src/lib/time.js';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { createApp } from '../src/web/app.js';
import { cleanup, settings, signIn, startDatabase, tempDir } from './helpers.js';

const PASSWORD = 'made-up-for-tests'; // clean-ok: only for tests
const FOLDER = '00000000-0000-4000-8000-00000000000a';
const DEAD = '00000000-0000-4000-8000-00000000000d';
const T0 = Date.parse('2026-12-18T10:00:00Z');
const MIN = 60_000;

test('local times in Israel, with both clock changes', () => {
  const iso = (list) => list.map((ms) => new Date(ms).toISOString());
  assert.deepEqual(iso(momentsOf('2026-12-18', '21:30')), ['2026-12-18T19:30:00.000Z']);
  assert.deepEqual(iso(momentsOf('2026-07-01', '21:30')), ['2026-07-01T18:30:00.000Z']);
  assert.deepEqual(iso(momentsOf('2026-10-25', '01:30')), ['2026-10-24T22:30:00.000Z', '2026-10-24T23:30:00.000Z']);
  assert.deepEqual(momentsOf('2026-03-27', '02:30'), []);
  const hours = (f) => { const r = rangeOf(f); return (r.to - r.from) / 3_600_000; };
  assert.equal(hours({ date: '2026-12-18', from: '00:00', to: '00:00' }), 24);
  assert.equal(hours({ date: '2026-10-25', from: '00:00', to: '00:00' }), 25);
  assert.equal(hours({ date: '2026-03-27', from: '00:00', to: '00:00' }), 23);
  assert.equal(hours({ date: '2026-12-18', from: '23:00', to: '01:00' }), 2);
  assert.equal(hours({ date: '2026-10-25', from: '01:30', to: '02:30' }), 2);
  assert.equal(hours({ date: '2026-10-25', from: '01:30', to: '02:30', fromSecond: true }), 1);
  assert.equal(hours({ date: '2026-10-25', from: '01:30', to: '01:30', toSecond: true }), 1);
  assert.equal(rangeOf({ date: '2026-10-25', from: '01:30', to: '05:00' }).fromTwice, true);
  assert.deepEqual(israel(rangeOf({ date: '2026-03-27', from: '02:30', to: '05:00' }).from).time, '03:30:00');
  assert.equal(rangeOf({ date: '', from: '01:00', to: '02:00' }), null);
});

test('what the timeline draws, and where one can jump', () => {
  const seg = (i, kind = 'ok', ms = MIN) => ({ id: String(i), kind, start: T0 + i * MIN, end: T0 + i * MIN + ms });
  const list = [seg(0), seg(1, 'ok', 59_200), seg(2), seg(3, 'damaged'), seg(6), seg(7, 'deleted')];
  const spans = spansOf(list, T0 + 30_000, T0 + 20 * MIN, T0 + 8 * MIN, T0 + 8.5 * MIN);
  assert.deepEqual(spans.map((s) => [s.kind, (s.start - T0) / MIN, (s.end - T0) / MIN]), [['ok', 0.5, 3], ['damaged', 3, 4], ['ok', 6, 7], ['deleted', 7, 8], ['writing', 8, 8.5]]);
  assert.equal(nearest(list, T0 + 1.5 * MIN).segment.id, '1');
  assert.deepEqual([nearest(list, T0 + 5.9 * MIN).at, nearest(list, T0 + 4 * MIN).segment.id], [T0 + 6 * MIN, '2']);
  assert.equal(nearest([seg(0, 'damaged')], T0), null);
  assert.equal(jump(list, T0 + 2 * MIN + 50_000, 30), T0 + 6 * MIN + 20_000, 'the gap does not count');
  assert.equal(jump(list, T0 + 6 * MIN + 10_000, -30), T0 + 2 * MIN + 40_000);
  assert.equal(jump(list, T0, -30), T0);
  assert.ok(jump(list, T0 + 6.9 * MIN, 30) < T0 + 7 * MIN);
  const day = ticks(T0, T0 + 24 * 60 * MIN, 1000);
  assert.ok(day.length >= 6 && day.length <= 13 && day.every((t) => t % (60 * MIN) === 0));
});

describe('playback', { concurrency: 4 }, () => {
  let mongo;
  let count = 0;
  const undo = [];
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase({ after: (fn) => undo.push(fn) }); });

  async function create(t, { storage, over = {} } = {}) {
    const dir = tempDir(t);
    const db = new Database(mongo.uri(`p${count += 1}`));
    cleanup(t, () => db.close());
    const config = parseConfig(JSON.stringify({ ...settings(), ...over }), path.join(dir, 'app.json'));
    const accounts = new Accounts(db, { cost: 4 });
    const c = { dir, db, accounts, work: config.recorder.workDir, root: path.join(dir, 'recordings'), reports: { cameras: { at: Date.now(), problems: [], cameras: [{ id: 'cam-a', writingSinceMs: T0 + 99 * MIN }] }, ...(storage ? { storage } : {}) }, errors: [] };
    mkdirSync(path.join(dir, 'state'));
    writeFileSync(path.join(dir, 'state', 'locations.last-good.json'), JSON.stringify([{ id: FOLDER, name: 'Main', root: c.root, default: true }, { id: DEAD, name: 'Dead', root: '\\\\192.0.2.1\\x' }])); // clean-ok: a made-up share
    await db.sources.insertMany([{ _id: 'cam-a', slug: 'gate', name: 'Gate', groups: ['north'] }, { _id: 'cam-b', slug: 'yard', name: 'Yard', groups: [] }]);
    await db.ready();
    await accounts.addUser({ username: 'admin', password: PASSWORD, role: 'administrator' });
    await accounts.addUser({ username: 'guard', password: PASSWORD, role: 'user' });
    const app = createApp({ basePath: '/', accounts, db, config, getState: () => ({ parts: [], reports: c.reports }), log: { error: (e) => c.errors.push(e) }, fileTiming: { answerMs: 700, againMs: 60, atOnce: 2 } });
    const server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s))); });
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    c.url = `http://127.0.0.1:${server.address().port}/`;
    c.cookie = await signIn(c.url, { username: 'admin', password: PASSWORD });
    c.get = (p, headers = {}) => fetch(c.url + p, { headers: { cookie: c.cookie, ...headers } });
    c.json = async (p) => (await c.get(p)).json();
    /** An entry and its file. The content is the minute, so a wrong file is noticed. */
    c.put = async (i, { state = 'stored', where = 'storage', sourceId = 'cam-a', locationId = FOLDER, ms = MIN, enteredAt = new Date(T0) } = {}) => {
      const content = Buffer.from(`minute ${i} `.repeat(60_000));
      const origin = `gate/20261218T100000000Z/${i}.ts`;
      const relPath = `gate/2026-12-18/${i}.ts`;
      const file = where === 'work' ? path.join(c.work, origin) : path.join(c.root, relPath);
      if (locationId === FOLDER && where !== 'nowhere') { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, content); }
      const { insertedId } = await db.recordings.insertOne({ origin: `${sourceId}${origin}`.replace(sourceId, ''), sourceId, state, startUtc: new Date(T0 + i * MIN), endUtc: new Date(T0 + i * MIN + ms), durationMs: ms, size: content.length, enteredAt, ...(where === 'work' ? { work: true } : { locationId, relPath }) });
      return { id: insertedId.toHexString(), content, file };
    };
    c.range = (from, to, camera = 'cam-a') => `camera=${camera}&from=${T0 + from * MIN}&to=${T0 + to * MIN}`;
    return c;
  }
  const idsIn = (m3u8) => [...m3u8.matchAll(/^segment\/([0-9a-f]{24})\.ts$/gm)].map((m) => m[1]);

  test('the timeline and the playlist agree, with damaged, deleted and later files', async (t) => {
    const c = await create(t);
    const files = [];
    for (const [i, state] of ['stored', 'indexed', 'quarantined', 'missing', 'stored', 'stored'].entries()) files.push(await c.put(i, { state, ms: i === 4 ? 12_345 : MIN }));
    const r = await c.json(`api/recordings?${c.range(0.5, 5.5)}`);
    assert.deepEqual(r.segments.map((s) => s.kind), ['ok', 'ok', 'damaged', 'deleted', 'ok', 'ok']);
    assert.equal(r.writingSince, T0 + 99 * MIN);
    await c.put(5.2, { enteredAt: new Date(Date.now() + 60_000) });   // entered after the search
    const res = await c.get(`api/playlist.m3u8?${c.range(0.5, 5.5)}&asOf=${r.asOf}`);
    const text = await res.text();
    assert.match(res.headers.get('content-type'), /mpegurl/);
    assert.deepEqual(idsIn(text), r.segments.filter((s) => s.kind === 'ok').map((s) => s.id));
    assert.equal(text.match(/#EXT-X-DISCONTINUITY/g).length, 4);
    assert.ok(text.includes('#EXTINF:12.345,') && text.includes('#EXT-X-TARGETDURATION:60') && text.endsWith('#EXT-X-ENDLIST\n'));
    assert.ok(text.includes('#EXT-X-PROGRAM-DATE-TIME:2026-12-18T10:00:00.000Z'));
    const without = await (await c.get(`api/playlist.m3u8?${c.range(0.5, 5.5)}&skip=${files[0].id},${files[4].id}`)).text();
    assert.deepEqual(idsIn(without), [files[1].id, files[5].id]);
    assert.equal((await c.json(`api/recordings?${c.range(1, 2)}`)).segments.length, 1, 'neighbours are not part of the range');
  });

  test('wrong ranges and cameras get a clear answer', async (t) => {
    const c = await create(t);
    for (const [q, status, error] of [
      [c.range(0, 24 * 60), 200], [c.range(0, 25 * 60), 200], [c.range(0, 25 * 60 + 1), 400, 'range-long'], [c.range(5, 5), 400, 'bad-request'],
      ['camera=cam-a&from=x&to=2', 400, 'bad-request'], ['camera=cam-a', 400, 'bad-request'], [c.range(0, 1, 'none'), 404, 'not-found'],
      [`${c.range(0, 1)}&camera=cam-b`, 404, 'not-found'], [c.range(0, 1).replace('camera=', 'camera[$ne]='), 404, 'not-found'],
    ]) {
      for (const p of ['api/recordings', 'api/playlist.m3u8']) {
        const res = await c.get(`${p}?${q}`);
        assert.equal(res.status, status, `${p} ${q}`);
        if (error) assert.deepEqual(await res.json(), { error });
      }
    }
    for (const id of ['x', '0'.repeat(24), '..%2f..%2fapp.json', '%2e%2e%5c', `${'0'.repeat(23)}g`]) assert.equal((await c.get(`api/segment/${id}.ts`)).status, 404, id);
    assert.deepEqual(c.errors, []);
  });

  test('a new name is there at once, and a removed camera stays only while it has recordings', async (t) => {
    const [A, B] = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
    const c = await create(t);
    await c.db.sources.deleteMany({});
    await c.db.sources.insertMany([{ _id: A, slug: 'gate', name: 'Gate', groups: [] }, { _id: B, slug: 'yard', name: 'Yard', groups: [] }]);
    const file = path.join(c.dir, 'sources.json');
    const entry = (id, name, port) => ({ id, slug: name === 'Yard' ? 'yard' : 'gate', name, protocol: 'udp-unicast', address: '127.0.0.1', port, groups: [] });
    const list = async () => (await c.json('api/cameras')).cameras.sort((a, b) => a.id.localeCompare(b.id));
    writeFileSync(file, JSON.stringify([entry(A, 'New name', 5001), entry(B, 'Yard', 5002)]));
    assert.deepEqual(await list(), [{ id: A, name: 'New name' }, { id: B, name: 'Yard' }]);
    writeFileSync(file, JSON.stringify([entry(A, 'New name', 5001)]));
    assert.deepEqual(await list(), [{ id: A, name: 'New name' }], 'nothing was recorded, so nothing can be searched');
    const b = await c.put(1, { sourceId: B });
    assert.deepEqual(await list(), [{ id: A, name: 'New name' }, { id: B, name: 'Yard', removed: true }]);
    assert.equal((await c.get(`api/segment/${b.id}.ts`)).status, 200, 'its recordings can still be watched');
    await c.db.recordings.updateMany({ sourceId: B }, { $set: { state: 'deleted' } });
    assert.deepEqual(await list(), [{ id: A, name: 'New name' }]);
    writeFileSync(file, '{');
    assert.deepEqual((await list()).length, 2, 'a list that can not be read removes nobody');
  });

  test('a user sees only the cameras of the allowed groups, everywhere', async (t) => {
    const c = await create(t);
    const a = await c.put(0);
    const b = await c.put(1, { sourceId: 'cam-b' });
    await c.accounts.setGroups('user', ['north']);
    c.cookie = await signIn(c.url, { username: 'guard', password: PASSWORD });
    assert.deepEqual((await c.json('api/cameras')).cameras, [{ id: 'cam-a', name: 'Gate' }]);
    assert.equal((await c.get(`api/segment/${a.id}.ts`)).status, 200);
    for (const p of [`api/recordings?${c.range(0, 5, 'cam-b')}`, `api/playlist.m3u8?${c.range(0, 5, 'cam-b')}`, `api/segment/${b.id}.ts`]) {
      const res = await c.get(p);
      assert.deepEqual([res.status, await res.json()], [404, { error: 'not-found' }], p);
    }
  });

  test('a file comes whole or in parts, from the working folder or the storage folder, also when it is moved', async (t) => {
    const c = await create(t);
    const stored = await c.put(0);
    const work = await c.put(1, { state: 'indexed', where: 'work' });
    for (const f of [stored, work]) {
      const res = await c.get(`api/segment/${f.id}.ts`);
      assert.equal(res.headers.get('content-type'), 'video/mp2t');
      assert.match(res.headers.get('cache-control'), /private, no-store/);
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(f.content));
    }
    const part = async (range) => { const res = await c.get(`api/segment/${stored.id}.ts`, { range }); return [res.status, res.headers.get('content-range'), Buffer.from(await res.arrayBuffer())]; };
    const size = stored.content.length;
    const [status, header, body] = await part('bytes=300000-499999');
    assert.deepEqual([status, header], [206, `bytes 300000-499999/${size}`]);
    assert.ok(body.equals(stored.content.subarray(300_000, 500_000)));
    assert.ok((await part('bytes=-10'))[2].equals(stored.content.subarray(-10)));
    assert.ok((await part(`bytes=${size - 5}-`))[2].equals(stored.content.subarray(-5)));
    assert.equal((await part(`bytes=${size}-`))[0], 416);

    // The mover works in this order: rename, then write the new place into the entry.
    const target = path.join(c.root, 'gate', '2026-12-18', 'moved.ts');
    renameSync(work.file, target);
    const waiting = c.get(`api/segment/${work.id}.ts`);
    await new Promise((resolve) => { setTimeout(resolve, 90); });
    await c.db.recordings.updateOne({ origin: 'gate/20261218T100000000Z/1.ts' }, { $set: { state: 'stored', locationId: FOLDER, relPath: 'gate/2026-12-18/moved.ts' }, $unset: { work: '' } });
    const res = await waiting;
    assert.equal(res.status, 200);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(work.content));
    rmSync(target);
    assert.equal((await c.get(`api/segment/${work.id}.ts`)).status, 404);
    assert.deepEqual(c.errors, []);
  });

  test('a dead server holds up neither the login nor other recordings', async (t) => {
    const c = await create(t);
    const good = await c.put(0);
    const dead = [];
    for (let i = 1; i <= 12; i += 1) dead.push(await c.put(i, { locationId: DEAD }));
    const started = performance.now();
    const asked = dead.map((d) => c.get(`api/segment/${d.id}.ts`).then((r) => [r.status, performance.now() - started]));
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    // This test program has only four threads, so the dead server may occupy two. The web server has sixteen.
    const s = performance.now();
    assert.equal((await c.get(`api/segment/${good.id}.ts`)).status, 200);
    await signIn(c.url, { username: 'admin', password: PASSWORD });
    assert.ok(performance.now() - s < 1500, `${performance.now() - s} ms`);
    for (const [status, ms] of await Promise.all(asked)) { assert.equal(status, 504); assert.ok(ms < 3000, `${ms} ms`); }
    // When the mover says that it is away, nobody waits at all.
    c.reports.storage = { at: Date.now(), locations: [{ id: DEAD, state: 'unreachable' }] };
    const again = performance.now();
    assert.equal((await c.get(`api/segment/${dead[0].id}.ts`)).status, 503);
    assert.ok(performance.now() - again < 300);
  });

  test('playing is noted once in the audit log, or not at all when it is turned off', async (t) => {
    for (const auditPlayback of [true, false]) {
      const c = await create(t, { over: { access: { auditPlayback } } });
      await c.put(0);
      for (let i = 0; i < 3; i += 1) await c.get(`api/playlist.m3u8?${c.range(0, 5)}`);
      await c.get(`api/recordings?${c.range(0, 5)}`);
      const notes = (await c.accounts.lastAudit()).filter((e) => e.action === 'playback');
      assert.equal(notes.length, auditPlayback ? 1 : 0);
      if (auditPlayback) assert.deepEqual([notes[0].username, notes[0].detail.camera, notes[0].detail.from.getTime()], ['admin', 'Gate', T0]);
    }
  });

  test('a whole day is found and its playlist made in well under two seconds, in a large database', async (t) => {
    const c = await create(t);
    const doc = (i, sourceId) => ({ origin: `${sourceId}/${i}`, sourceId, state: 'stored', startUtc: new Date(T0 + i * MIN), endUtc: new Date(T0 + (i + 1) * MIN), durationMs: MIN, size: 1e6, enteredAt: new Date(T0), locationId: FOLDER, relPath: `${sourceId}/${i}` });
    for (const s of ['cam-a', 'cam-b', 'cam-c', 'cam-d', 'cam-e']) await c.db.recordings.insertMany(Array.from({ length: 30 * 1440 }, (_, i) => doc(i, s)), { ordered: false, writeConcern: { w: 1, journal: false } });
    const s = performance.now();
    const r = await c.json(`api/recordings?${c.range(15 * 1440, 16 * 1440)}`);
    const list = await (await c.get(`api/playlist.m3u8?${c.range(15 * 1440, 16 * 1440)}&asOf=${r.asOf}`)).text();
    const ms = performance.now() - s;
    assert.deepEqual([r.segments.length, idsIn(list).length], [1440, 1440]);
    assert.ok(ms < 2000, `${ms} ms`);
  });
});
