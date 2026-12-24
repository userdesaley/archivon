import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { createApp } from '../src/web/app.js';
import { Joiner, PACKET, readTables } from '../src/web/live-view/joiner.js';
import { PcLimits } from '../src/web/live-view/limits.js';
import { PieceDelay, readPlaylist } from '../src/web/live-view/piece-delay.js';
import { ADMIN, camera, cleanup, makeVideo, settings, signIn, startDatabase, tempDir, waitFor as waitLong } from './helpers.js';
import { recordAlong, roomy, said, watch } from './live-viewer.js';

const waitFor = (what, check, limitMs = 15_000) => waitLong(what, check, limitMs);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const PASSWORD = ADMIN.password;
const run = promisify(execFile);

/** The times of all pictures in a stream, in seconds, as another program reads them. */
async function timesOf(file, which = 'v:0') {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', which, '-show_entries', 'packet=dts_time', '-of', 'csv=p=0', file], { windowsHide: true, maxBuffer: 1 << 24 });
  return stdout.split(/\r?\n/).map((l) => Number.parseFloat(l)).filter(Number.isFinite);
}

describe('live view', { concurrency: 4 }, () => {
  let mongo;
  let video;
  let count = 0;
  const undo = [];
  const own = { after: (fn) => undo.push(fn) };
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { [mongo, video] = await Promise.all([startDatabase(own), makeVideo(tempDir(own))]); });

  /** The web part with `ids` as cameras that are recorded now. */
  async function create(t, ids = [], { timing = {}, segmentS = 3, limits = roomy(), over = {} } = {}) {
    const dir = tempDir(t);
    const db = new Database(mongo.uri(`l${count += 1}`));
    cleanup(t, () => db.close());
    const accounts = new Accounts(db, { cost: 4 });
    await accounts.addUser({ ...ADMIN, role: 'administrator' });
    const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
    const c = { db, accounts, config, limits, errors: [], cameras: ids.map((id) => said(id, over[id])), at: null };
    c.film = Object.fromEntries(ids.map((id) => [id, recordAlong(t, { video, workDir: config.recorder.workDir, slug: id, segmentS })]));
    for (const x of c.cameras) x.run = c.film[x.id].run;
    const app = createApp({ basePath: '/', accounts, db, config, limits, getState: () => ({ parts: [], reports: { cameras: { at: c.at ?? Date.now(), problems: [], cameras: c.cameras } } }), log: { error: (e) => c.errors.push(e), warn: (e) => c.errors.push(e), info() {} }, liveTiming: { leaveMs: 1_000, ...timing } });
    const server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s))); });
    cleanup(t, () => { app.live.stop(); server.closeAllConnections(); server.close(); });
    Object.assign(c, { live: app.live, url: `http://127.0.0.1:${server.address().port}/` });
    c.watch = (o) => watch(t, c.url, ADMIN, o);
    c.settled = (what, cameras, pictures) => waitFor(what, () => { const s = c.live.status(); return s.cameras === cameras && s.files === cameras && s.pictures === pictures; });
    return c;
  }

  test('the files of a camera become one stream: every picture is there once, and the time goes on', async (t) => {
    const c = await create(t, ['gate'], { segmentS: 2 });
    const v = await c.watch({ keep: true });
    await v.wish(['gate']);
    await waitFor('several files', () => readdirSync(c.film.gate.runDir).length >= 5 && v.open.has('gate'), 20_000);
    const { stream, codec, sound } = v.open.get('gate');
    assert.deepEqual([codec, sound], ['h264', false]);
    const file = path.join(tempDir(t), 'joined.ts');
    const { data, first, time } = { ...v.streams.get(stream) };
    writeFileSync(file, Buffer.concat(data));
    const times = await timesOf(file);
    assert.ok(times.length > 120, `${times.length} pictures`);
    times.slice(1).forEach((x, i) => assert.ok(Math.abs(x - times[i] - 0.04) < 0.002, `picture ${i} came after ${x - times[i]} s`));
    assert.ok(Math.abs(times[0] - first / 90_000) < 0.01);
    assert.ok(Math.abs(times.at(-1) - time / 90_000) < 0.1);
    assert.equal(v.news.filter((n) => n.type === 'open').length, 1, 'the change of the file is not a new beginning');
    assert.deepEqual(c.errors, []);
  });

  test('sound goes on over the change of a file, and stays together with the picture', async (t) => {
    const c = await create(t);
    const loud = path.join(tempDir(t), 'loud.ts');
    await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', '-f', 'mpegts', loud], { windowsHide: true });
    const film = recordAlong(t, { video: loud, workDir: c.config.recorder.workDir, slug: 'loud', segmentS: 2, sound: true });
    c.cameras.push(said('loud', { run: film.run }));
    const v = await c.watch({ keep: true });
    await v.wish(['loud']);
    await waitFor('several files', () => readdirSync(film.runDir).length >= 5 && v.open.has('loud'), 20_000);
    const { stream, sound } = v.open.get('loud');
    assert.equal(sound, true);
    const file = path.join(tempDir(t), 'joined.ts');
    writeFileSync(file, Buffer.concat(v.streams.get(stream).data));
    const [pictures, tones] = [await timesOf(file), await timesOf(file, 'a:0')];
    tones.slice(1).forEach((x, i) => assert.ok(x - tones[i] > 0 && x - tones[i] < 0.06, `sound ${i} came after ${x - tones[i]} s`));
    assert.ok(tones.length > 200 && Math.abs(tones.at(-1) - pictures.at(-1)) < 0.5, `${tones.at(-1)} and ${pictures.at(-1)}`);
    assert.ok(Math.abs((tones.at(-1) - tones[0]) / (tones.length - 1) - 1024 / 48_000) < 0.0005, 'nothing is missing or too much');
  });

  test('a file can be moved while somebody watches, and a new run of the camera goes on in the same window', async (t) => {
    const c = await create(t, ['gate'], { segmentS: 2 });
    const v = await c.watch();
    await v.wish(['gate']);
    await waitFor('a picture', () => v.alive().length);
    const away = path.join(c.config.recorder.workDir, 'away');
    mkdirSync(away);
    for (let i = 0; i < 2; i += 1) {
      const done = await waitFor('a finished file', () => { const all = readdirSync(c.film.gate.runDir).sort(); return all.length > 1 && all[0]; });
      renameSync(path.join(c.film.gate.runDir, done), path.join(away, done));   // as the indexer and the mover do
    }
    rmSync(away, { recursive: true });
    assert.deepEqual(v.alive(), ['gate']);
    const before = v.open.get('gate').stream;
    await c.film.gate.stop();
    Object.assign(c.cameras[0], { run: null, state: 'offline', lastDataMs: 20_000 });
    await waitFor('the new state', () => v.cameras[0].state === 'offline' && v.cameras[0].last !== null);
    c.film.gate = recordAlong(t, { video, workDir: c.config.recorder.workDir, slug: 'gate' });
    Object.assign(c.cameras[0], { run: c.film.gate.run, state: 'healthy', lastDataMs: 100 });
    await waitFor('the camera again', () => v.open.get('gate').stream !== before && v.alive().length);
    assert.deepEqual(c.errors, []);
  });

  test('from many boxes to few: what is not shown is closed, what stays goes on without a break', async (t) => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const c = await create(t, ids);
    const v = await c.watch();
    assert.equal(c.live.status().cameras, 0, 'nothing is read before somebody wants it');
    await v.wish(ids);
    await c.settled('all six', 6, 6);
    await waitFor('six pictures', () => v.alive().length === 6);
    const streams = Object.fromEntries([...v.open].map(([id, o]) => [id, o.stream]));
    const parts = v.streams.get(streams.a).parts;
    await v.wish(['a']);
    assert.equal(c.live.status().pictures, 1);
    await c.settled('only one to be read', 1, 1);
    await wait(800);
    assert.deepEqual(v.alive(), ['a']);
    const quiet = ids.slice(1).map((id) => v.streams.get(streams[id]).bytes);
    await wait(500);
    assert.deepEqual(ids.slice(1).map((id) => v.streams.get(streams[id]).bytes), quiet, 'nothing more came of the five others');
    assert.equal(v.open.get('a').stream, streams.a, 'the one that stayed was not opened again');
    assert.ok(v.streams.get(streams.a).parts > parts + 20);
    await v.wish([]);
    await c.settled('nothing to be read', 0, 0);
    // Two hundred quick changes. Only the last one counts, whatever order they arrive in.
    const wishes = Array.from({ length: 200 }, (_, i) => v.wish(ids.slice(i % 5, (i % 5) + 1 + (i % 3)), { step: 1_000 + i }));
    await Promise.all(wishes);
    assert.equal((await v.wish(['b', 'c'], { step: 900 })).step, 1_199, 'an old wish that comes late is not followed');
    await v.wish(['f'], { step: 2_000 });
    await c.settled('only the last one', 1, 1);
    await waitFor('its picture', () => v.alive().join() === 'f');
    await v.close();
    await c.settled('nobody to be there', 0, 0);
    assert.equal(c.live.status().viewers, 0);
    assert.equal(c.limits.running, false, 'without viewers nothing is measured either');
    assert.deepEqual(c.errors, []);
  });

  test('many viewers: the camera is read once, and a new one sees a picture at once', async (t) => {
    const c = await create(t, ['gate']);
    const viewers = await Promise.all(Array.from({ length: 5 }, () => c.watch()));
    for (const v of viewers) {
      const asked = Date.now();
      await v.wish(['gate']);
      await waitFor('a picture', () => v.streams.size);
      assert.ok(viewers.indexOf(v) === 0 || Date.now() - asked < 300, `${Date.now() - asked} ms`);
    }
    assert.deepEqual([c.live.status().cameras, c.live.status().files, c.live.status().pictures], [1, 1, 5]);
    assert.equal(new Set(viewers.map((v) => v.open.get('gate').stream)).size, 1);
    await Promise.all(viewers.slice(1).map((v) => v.close()));
    await c.settled('the last viewer', 1, 1);
    // Leaving for a moment, as with a reload of the page, doesn't close the file.
    const stream = viewers[0].open.get('gate').stream;
    await viewers[0].wish([]);
    await wait(300);
    await viewers[0].wish(['gate'], { turn: 1 });
    assert.equal((await waitFor('it again', () => viewers[0].open.get('gate').turn === 1 && viewers[0].open.get('gate'))).stream, stream);
  });

  test('a viewer who can not keep up gets fewer pictures, and one whom nothing reaches is let go', async (t) => {
    const c = await create(t, ['a', 'b', 'c', 'd'], { timing: { deadMs: 2_500 } });
    const [slow, quick] = [await c.watch(), await c.watch()];
    for (const v of [slow, quick]) await v.wish(['a', 'b', 'c', 'd']);
    await waitFor('pictures', () => slow.alive().length === 4 && quick.alive().length === 4);
    // This connection swallows everything at first, so the picture is made much larger by asking for it again and again.
    slow.hold();
    let turn = 1;
    const more = setInterval(() => { slow.wish(['a', 'b', 'c', 'd'], { turn: turn += 1 }).catch(() => {}); }, 5);
    cleanup(t, () => clearInterval(more));
    await waitFor('the slow one to be let go', () => c.live.status().viewers === 1, 40_000);
    clearInterval(more);
    assert.equal(quick.alive().length, 4, 'nobody else notices');
    await c.settled('only the other', 4, 4);
  });

  test('only cameras that a user may see, only while signed in, and one line in the audit log', async (t) => {
    const c = await create(t, ['gate', 'yard'], { over: { gate: { groups: ['north'] }, yard: { groups: ['south'] } }, timing: { checkMs: 200 } });
    await c.accounts.addRole({ id: 'north', name: 'North', permissions: ['live.view'], groups: ['north'] });
    await c.accounts.addRole({ id: 'none', name: 'None', permissions: ['playback.view'], groups: null });
    for (const [username, role] of [['dana', 'north'], ['noa', 'none']]) await c.accounts.addUser({ username, password: PASSWORD, role });
    assert.equal((await watch(t, c.url, { username: 'noa', password: PASSWORD })).status, 403);
    const v = await watch(t, c.url, { username: 'dana', password: PASSWORD });
    await waitFor('the list', () => v.cameras.length);
    assert.deepEqual(v.cameras.map((x) => [x.id, x.name, x.groups]), [['gate', 'Camera gate', ['north']]]);
    assert.equal((await v.wish(['yard', 'gate', 'unknown'])).status, 200);
    await waitFor('a picture', () => v.alive().length);
    assert.deepEqual([...v.open.keys()], ['gate']);
    assert.ok(!JSON.stringify(v.news).includes('yard'));
    for (const turn of [1, 2, 3]) await v.wish(['gate'], { turn });
    const notes = await c.db.audit.find({ action: 'live' }).toArray();
    assert.deepEqual(notes.map((n) => [n.username, n.detail.cameras]), [['dana', ['Camera gate']]]);
    // Somebody else can't change this window.
    const admin = await c.watch();
    const step = 99;
    const foreign = await fetch(`${c.url}api/live/cameras`, { method: 'POST', headers: { cookie: admin.cookie, 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify({ view: v.view, step, cameras: [] }) });
    assert.equal(foreign.status, 404);
    for (const cameras of [null, [{ id: 1, turn: 0 }], [{ id: 'gate' }], Array.from({ length: 65 }, (_, i) => ({ id: `c${i}`, turn: 0 }))]) {
      const r = await fetch(`${c.url}api/live/cameras`, { method: 'POST', headers: { cookie: v.cookie, 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify({ view: v.view, step, cameras }) });
      assert.equal(r.status, 400);
    }
    await c.accounts.changeRole('north', { name: 'North', permissions: ['playback.view'], groups: ['north'] }, { actor: await c.accounts.session(admin.cookie.split('=')[1]) });
    await waitFor('the end', () => v.ended);
    assert.equal(v.news.at(-1).type, 'signed-out');
    await c.settled('nothing to be read', 0, 0);
  });

  test('when this computer has no room, a new picture waits and the open ones stay; in trouble the largest window gives way', async (t) => {
    const c = await create(t, ['a', 'b', 'c']);
    const [many, one] = [await c.watch(), await c.watch()];
    await many.wish(['a', 'b']);
    await one.wish(['a']);
    await waitFor('pictures', () => many.alive().length === 2 && one.alive().length === 1);
    c.limits.why = 'network';
    await many.wish(['a', 'b', 'c']);
    await waitFor('the answer', () => many.full.get('c') === 'network');
    assert.equal(many.alive().length, 2);
    c.limits.why = null;
    await waitFor('it to open by itself', () => many.alive().length === 3 && !many.full.size);
    c.limits.why = 'busy';
    c.limits.bad = true;
    await waitFor('the newest picture to go', () => many.full.get('c') === 'busy');
    await waitFor('the others to stay', () => many.alive().join() === 'a,b' && one.alive().join() === 'a');
    c.limits.why = null;
    await waitFor('all again', () => many.alive().length === 3);
  });

  test('the browser learns when each picture was made', async (t) => {
    const c = await create(t, ['gate']);
    const v = await c.watch();
    await v.wish(['gate']);
    await waitFor('pictures', () => v.alive().length);
    const { stream } = v.open.get('gate');
    await wait(2_000);
    const { zeros, now } = v.news.findLast((n) => n.type === 'beat');
    const s = v.streams.get(stream);
    const late = [Date.now() - (zeros[stream] + s.time / 90), now - (zeros[stream] + s.first / 90)];
    assert.ok(late[0] > -50 && late[0] < 600, `the newest picture is ${late[0]} ms old`);
    assert.ok(late[1] > 2_000 && late[1] < 5_000, `the first one was the newest full picture then, now ${late[1]} ms old`);
  });

  test('layouts belong to one user, keep their boxes, and never tell about a camera that the user may not see', async (t) => {
    const c = await create(t);
    writeFileSync(path.join(c.config.dataDir, 'sources.json'), JSON.stringify(['gate', 'yard', 'roof'].map((slug, i) => camera(5_000 + i, { id: `0000000${i}-0000-4000-8000-000000000000`, slug, name: slug, groups: [slug === 'yard' ? 'south' : 'north'] }))));
    const [gate, yard, roof] = [0, 1, 2].map((i) => `0000000${i}-0000-4000-8000-000000000000`);
    await c.accounts.addRole({ id: 'north', name: 'North', permissions: ['live.view'], groups: ['north'] });
    await c.accounts.addUser({ username: 'dana', password: PASSWORD, role: 'north' });
    const as = async (user) => { const cookie = await signIn(c.url, user); return async (what, value) => { const r = await fetch(`${c.url}api/live/layouts${what}`, { headers: { cookie, 'content-type': 'application/json', 'x-archivon': '1' }, ...(value ? { method: 'POST', body: JSON.stringify(value) } : {}) }); return { status: r.status, ...await r.json() }; }; };
    const [admin, dana] = [await as(ADMIN), await as({ username: 'dana', password: PASSWORD })];
    assert.deepEqual(await admin(''), { status: 200, layouts: [], last: null });
    const { id } = await admin('/save', { name: ' Night ', kind: '4', boxes: [gate, null, yard, gate, roof] });
    await admin('/last', { kind: '1', boxes: [yard, null, gate, roof], layout: id });
    const mine = await admin('');
    assert.deepEqual(mine.layouts, [{ id, name: 'Night', kind: '4', boxes: [gate, null, yard, null] }], 'only what fits, and each camera once');
    assert.deepEqual([mine.last.kind, mine.last.boxes, mine.last.layout], ['1', [yard, null, gate, roof], id], 'what does not fit now is not forgotten');
    assert.deepEqual((await admin('/save', { name: 'Night', kind: '4', boxes: [] })).issues, [{ field: 'name', code: 'taken' }]);
    assert.equal((await admin('/save', { id, name: 'Day', kind: '9', boxes: [roof] })).id, id);
    assert.deepEqual((await dana('')).layouts, []);
    for (const what of [{ id, name: 'x', kind: '4', boxes: [] }]) assert.equal((await dana('/save', what)).status, 404);
    assert.equal((await dana('/remove', { id })).status, 404);
    const own = await dana('/save', { name: 'Night', kind: '4', boxes: [yard, gate] });
    assert.deepEqual((await dana('')).layouts, [{ id: own.id, name: 'Night', kind: '4', boxes: [null, gate] }]);
    await c.db.layouts.updateOne({ _id: own.id }, { $set: { boxes: [gate, yard] } });      // she may have seen it before
    assert.ok(!JSON.stringify(await dana('')).includes(yard));
    for (const bad of [{ kind: '5', boxes: [] }, { kind: '4', boxes: 'x' }, { kind: '4', boxes: Array(17).fill(null) }, { kind: '4', boxes: [1] }, { kind: 'constructor', boxes: [] }]) assert.equal((await admin('/last', bad)).status, 400);
    for (const [name, code] of [['', 'missing'], ['x'.repeat(61), 'invalid'], [7, 'missing']]) assert.equal((await admin('/save', { name, kind: '4', boxes: [] })).issues[0].code, code);
    assert.equal((await admin('/remove', { id })).status, 200);
    assert.deepEqual((await admin('')).layouts, []);
  });

  test('roles that may watch recordings get live view once, and it stays away when it was taken', async (t) => {
    const db = new Database(mongo.uri(`l${count += 1}`));
    cleanup(t, () => db.close());
    await db.roles.insertMany([
      { _id: 'user', name: 'User', permissions: ['playback.view', 'health.view'], groups: null },
      { _id: 'x', name: 'Guards', permissions: ['playback.view'], groups: ['north'] },
      { _id: 'y', name: 'Technicians', permissions: ['sources.view'], groups: null },
    ]);
    const has = async () => Object.fromEntries((await db.roles.find().toArray()).map((r) => [r._id, r.permissions.includes('live.view')]));
    const by = { actor: { permissions: ['roles.manage'], role: 'administrator', groups: null } };
    const accounts = new Accounts(db, { cost: 4 });
    await accounts.roles();
    assert.deepEqual(await has(), { user: true, x: true, y: false, administrator: true, superuser: true });
    await accounts.changeRole('x', { name: 'Guards', permissions: ['playback.view'], groups: ['north'] }, by);
    await accounts.changeRole('y', { name: 'Technicians', permissions: ['playback.view'], groups: null }, by);
    await accounts.addRole({ id: 'z', name: 'New', permissions: ['playback.view'] }, by);
    await new Accounts(db, { cost: 4 }).roles();                 // the next start
    assert.deepEqual(await has(), { user: true, x: false, y: false, z: false, administrator: true, superuser: true });
  });
});

test('after many hours the clock of a stream begins anew, before it overflows', () => {
  // One packet with a picture at the given time, and the tables of our own FFmpeg.
  const picture = (time) => {
    const b = Buffer.alloc(PACKET, 0xff);
    b.set([0x47, 0x41, 0x00, 0x30, 7, 0x50, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5]);
    b.set([0x21 | (Math.floor(time / 2 ** 30) << 1), (time >> 22) & 0xff, ((time >> 14) & 0xfe) | 1, (time >> 7) & 0xff, ((time << 1) & 0xfe) | 1], 21);
    return b;
  };
  const j = new Joiner({ video: 256, sound: null, codec: 'h264' });
  const minute = 60 * 90_000;
  let last = 0;
  let files = 0;
  while (!j.full) {
    if (files) j.nextFile();
    for (const time of [0, minute - 3_600]) { const [s] = j.push(picture(time)); assert.ok(s.key && s.time >= last); last = s.time; }
    files += 1;
    assert.ok(last < 2 ** 33 - minute);
  }
  assert.ok(files > 1_190 && files < 1_210, `${files} files of a minute`);
  assert.equal(readTables(Buffer.alloc(PACKET * 3)), null);
});

test('the limits come from what this computer has, not from fixed numbers', () => {
  const gigabit = { addresses: ['192.0.2.10'], speed: 1e9, wireless: false, out: 0, in: 0 };
  const seen = { cpu: 0.2, loop: 0.1, free: 0.4, cards: [gigabit] };
  let now = 0;
  const limits = (config = { live: { share: 75, freeMemory: 15 } }) => { const l = new PcLimits({ config, measure: { start() {}, stop() {}, look: () => ({ ...seen, cards: seen.cards.map((c) => ({ ...c })) }) }, clock: () => now }); l.start(); return l; };
  /** How many pictures of 4 Mbps fit, one after the other. */
  const fits = (l, card = '192.0.2.10') => { let n = 0; while (n < 1_000 && !l.whyNot({ card, mbps: 4 })) { l.opened({ card, mbps: 4 }); n += 1; } return n; };
  const fresh = (config) => { const l = limits(config); l.look(); const n = fits(l); l.stop(); return n; };
  assert.equal(fresh(), 187);
  gigabit.speed = 1e8;
  assert.equal(fresh(), 18, 'a slower card, fewer pictures');
  gigabit.speed = 1e10;
  assert.equal(fresh(), 1_000);
  gigabit.speed = 1e9;
  gigabit.out = 5e8;
  assert.equal(fresh(), 62, 'recordings on their way to a network drive count');
  assert.equal(fresh({ live: { share: 50, freeMemory: 15 } }), 0, 'an administrator can make it stricter');
  Object.assign(gigabit, { out: 0, wireless: true });
  assert.equal(fresh(), 93);
  gigabit.wireless = false;
  const l = limits();
  l.look();
  assert.equal(fits(l, '127.0.0.1'), 1_000, 'nothing goes through a card on this computer itself');
  assert.equal(fits(l, '::ffff:192.0.2.10'), 187);
  now += 10_000;
  l.look();
  assert.ok(fits(l) > 100, 'what was opened counts only until it is measured');
  // The processor: a short peak means nothing, a long one does, and afterwards it waits until it is calm.
  l.stop();
  const p = limits();
  p.look(); p.look(); p.look();
  seen.cpu = 1;
  p.look();
  assert.equal(p.whyNot({ card: '192.0.2.10', mbps: 4 }), null);
  for (let i = 0; i < 5; i += 1) { now += 2_000; p.look(); }
  assert.equal(p.whyNot({ card: '192.0.2.10', mbps: 4 }), 'busy');
  assert.equal(p.trouble(), true);
  assert.equal(p.trouble(), false, 'one step at a time');
  seen.cpu = 0.1;
  for (let i = 0; i < 5; i += 1) { now += 2_000; p.look(); }
  assert.equal(p.trouble(), false);
  assert.equal(p.whyNot({ card: '192.0.2.10', mbps: 4 }), 'busy', 'not calm for long enough');
  now += 31_000;
  p.look();
  assert.equal(p.whyNot({ card: '192.0.2.10', mbps: 4 }), null);
  seen.free = 0.14;
  p.look();
  assert.equal(p.whyNot({ card: '127.0.0.1', mbps: 4 }), 'busy', 'memory counts for everybody');
  assert.equal(p.trouble(), false);
  seen.free = 0.04;
  p.look();
  assert.equal(p.trouble(), true);
  p.stop();
});

test('how late an HLS camera is, comes from its own list', async () => {
  const list = (first, n, s, time = true) => `#EXTM3U\n#EXT-X-TARGETDURATION:${s}\n${Array.from({ length: n }, (_, i) => `${time && i === 0 ? `#EXT-X-PROGRAM-DATE-TIME:${new Date(first).toISOString()}\n` : ''}#EXTINF:${s}.000,\np${i}.ts\n`).join('')}`;
  assert.equal(readPlaylist(list(1_000_000, 3, 6)).end, 1_018_000);
  assert.equal(readPlaylist(list(1_000_000, 3, 6, false)).end, null);
  assert.equal(readPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh.m3u8').next, 'low/index.m3u8');
  assert.equal(readPlaylist('<html>').end, null);
  // A camera whose pieces of 6 s come `late` after they were made. The recorder has the newest one half of the time.
  for (const [late, clock, right] of [[12_000, 0, 12_000], [1_000, 0, 1_000], [12_000, 3_600_000, null], [2_000, 9_000, null]]) {
    const start = Date.now() - 100_000;
    const follower = { stream: 1, last: 0, zero: start + late };
    let piece = 10;
    const delay = new PieceDelay(async () => start + clock + piece * 6_000);
    for (let i = 0; i < 6; i += 1) {
      follower.last = (piece - (i % 2)) * 6_000 * 90;
      delay.look(follower, Infinity);
      await wait(1);
      piece += 1;
    }
    const zero = delay.zero(follower);
    assert.equal(zero === null ? null : follower.zero - zero, right);
    follower.stream = 2;                                         // the camera begins anew
    delay.look(follower, Infinity);
    assert.equal(delay.zero(follower), follower.zero);
  }
});
