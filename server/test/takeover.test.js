// Everything here is made up: files, cameras and users in the form of the old system.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { parseLocations } from '../src/mover/locations.js';
import { Mover } from '../src/mover/mover.js';
import { Place } from '../src/mover/place.js';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { israelTime, momentsOf } from '../src/shared/israel-time.js';
import { readName, timesOf } from '../src/shared/old-recording.js';
import { MANAGER, reportOf, Takeover, TakeoverError } from '../src/tools/takeover-work.js';
import { createApp } from '../src/web/app.js';
import { Documents } from '../src/web/documents.js';
import { Recordings } from '../src/web/recordings.js';
import { Repacker } from '../src/web/repack.js';
import { ADMIN, camera, cleanup, settings, signIn, startDatabase, tempDir, waitFor } from './helpers.js';

const run = promisify(execFile);
const at = (text) => Date.parse(text);
const DAY = 86_400_000;
const T = at('2026-07-15T05:00:00Z');                             // 08:00 in Israel

test('the time in a name is read as Israel time, in summer, winter, and on both changes of the clock', () => {
  const iso = (d, t) => momentsOf(d, t).map((ms) => new Date(ms).toISOString().slice(0, 16));
  assert.deepEqual(iso('20260715', '080000'), ['2026-07-15T05:00']);
  assert.deepEqual(iso('20261218', '080000'), ['2026-12-18T06:00']);
  assert.deepEqual(iso('20261025', '013000'), ['2026-10-24T22:30', '2026-10-24T23:30'], 'this hour exists twice');
  assert.deepEqual(iso('20261025', '003000'), ['2026-10-24T21:30']);
  assert.deepEqual(iso('20261025', '023000'), ['2026-10-25T00:30']);
  assert.deepEqual(iso('20260327', '023000'), [], 'this hour does not exist');
  assert.deepEqual(iso('20260327', '033000'), ['2026-03-27T00:30']);
  for (const bad of [['20261301', '080000'], ['20260230', '080000'], ['20260715', '250000']]) assert.deepEqual(momentsOf(...bad), []);
  for (let ms = at('2026-10-24T18:00:00Z'); ms < at('2026-10-25T04:00:00Z'); ms += 17 * 60_000) {
    const { stamp } = israelTime(ms);
    assert.ok(momentsOf(stamp.slice(0, 8), stamp.slice(9, 15)).includes(ms), stamp);
  }
});

test('names of old files', () => {
  assert.equal(readName('שער צפוני_2_20260715_080000.mp4').camera, 'שער צפוני_2');
  for (const other of ['x.mp4', 'a_20260715_080000.ts', '_20260715_080000.mp4', 'a_20260715_080000.mp4.tmp', 'a_2026071_080000.mp4', 'a_20260715_240000.mp4', 'Thumbs.db']) assert.equal(readName(other), null, other);
});

test('the true time comes from the moment the file was finished, and from the name when that was lost', () => {
  const { starts } = readName('a_20260715_080000.mp4');
  assert.deepEqual(timesOf(starts, T + 60_500), { startMs: T, endMs: T + 60_500, by: 'file' });
  assert.deepEqual(timesOf(starts, T + 60_500, 59_800), { startMs: T + 700, endMs: T + 60_500, by: 'file' });
  for (const copied of [T + 90 * DAY, T - 5000, T + 3_600_000]) {
    assert.deepEqual(timesOf(starts, copied), { startMs: T, endMs: T + 60_000, by: 'name' });
    assert.deepEqual(timesOf(starts, copied, 58_000), { startMs: T, endMs: T + 58_000, by: 'name' });
  }
  const twice = readName('a_20261025_013000.mp4').starts;
  for (const s of ['2026-10-24T22:30:00Z', '2026-10-24T23:30:00Z'].map(at)) {
    assert.equal(timesOf(twice, s + 60_000).startMs, s);
    assert.equal(timesOf(twice, s + 60_000, 60_000).startMs, s);
  }
  assert.equal(timesOf(twice, at('2027-01-01T00:00:00Z'), 60_000).startMs, at('2026-10-24T23:30:00Z'), 'the old system kept only the second one');
});

test('a read-only folder is never the default and never written to', async (t) => {
  const dir = tempDir(t);
  const entry = (over) => ({ id: '00000000-0000-4000-8000-0000000000aa', name: 'x', root: 'D:\\Old', readOnly: true, ...over });
  assert.equal(parseLocations(JSON.stringify([entry()]), 'C:\\work').length, 1, 'it may be alone');
  assert.throws(() => parseLocations(JSON.stringify([entry({ default: true })]), 'C:\\work'));
  assert.throws(() => parseLocations(JSON.stringify([entry(), { id: '00000000-0000-4000-8000-0000000000ab', name: 'y', root: 'E:\\New' }]), 'C:\\work'));
  const place = new Place({ root: dir, id: 'x', installation: 'y', readOnly: true });
  await place.verify(true);
  await assert.rejects(place.take(path.join(dir, 'a'), 'b/c.ts'), /nothing may be written/);
  await assert.rejects(place.copy(path.join(dir, 'a'), 'b/c.ts', 1), /nothing may be written/);
  assert.deepEqual(readdirSync(dir), []);
});

describe('taking over the old system', { concurrency: 4 }, () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  let mongo; let film; let count = 0;
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    mongo = await startDatabase(suite);
    film = path.join(tempDir(suite), 'four.mp4');
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=440:sample_rate=8000', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-c:a', 'aac', film], { windowsHide: true });
  });

  /** An installation of Archivon and an old system next to it. */
  async function create(t, { cameras = [] } = {}) {
    const dir = tempDir(t);
    const uri = mongo.uri(`take${count += 1}`);
    const raw = { ...settings(), dataDir: 'data', recorder: { workDir: path.join(dir, 'work') }, database: { uri } };
    const c = { dir, raw, old: path.join(dir, 'old archive'), config: parseConfig(JSON.stringify(raw), path.join(dir, 'app.json')), errors: [], log: { info() {}, warn() {}, error: (...a) => c.errors.push(a.at(-1)) } };
    const data = c.config.dataDir;
    c.db = new Database(uri);
    cleanup(t, () => c.db.close());
    await c.db.ready();
    mkdirSync(path.join(data, 'state'), { recursive: true }); mkdirSync(c.old);
    writeFileSync(path.join(data, 'sources.json'), JSON.stringify(cameras));
    writeFileSync(path.join(data, 'locations.json'), JSON.stringify([{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Main', root: path.join(dir, 'new'), default: true }]));
    c.accounts = new Accounts(c.db, { cost: 4 });
    c.documents = new Documents({ db: c.db, config: c.config });
    c.work = new Takeover({ db: c.db, accounts: c.accounts, documents: c.documents, config: c.config });
    /** A file of the old system that began at this moment. `written`: when Windows says that it was changed. */
    c.file = (name, start, { from = film, written = start + 4000 } = {}) => {
      const { stamp } = israelTime(start);
      const file = path.join(c.old, name, `${name}_${stamp.slice(0, 8)}_${stamp.slice(9, 15)}.mp4`);
      mkdirSync(path.dirname(file), { recursive: true });
      copyFileSync(from, file);
      utimesSync(file, new Date(written), new Date(written));
      return file;
    };
    /** Everything in a folder that could have been changed. */
    c.picture = (root = c.old) => readdirSync(root, { recursive: true }).sort().map((f) => { const s = statSync(path.join(root, f)); return s.isFile() ? `${f} ${s.size} ${s.mtimeMs}` : f; });
    c.json = (name, value) => { const f = path.join(dir, name); writeFileSync(f, JSON.stringify(value)); return f; };
    c.take = async (input) => c.work.apply(await c.work.look(input));
    c.go = async () => {
      c.mover = new Mover({ config: c.config, log: c.log, timing: { listMs: 100, statusMs: 100 }, locationTiming: { idleMs: 100, verifyMs: 300, retryMs: [200], usageMs: 200, firstCheckMs: 100 } });
      const { mover } = c;
      cleanup(t, () => mover.stop());
      await mover.start();
      c.place = () => mover.status().locations.find((l) => l.readOnly);
    };
    c.checked = () => waitFor('all files to be checked', async () => await c.db.recordings.countDocuments({ unchecked: true }) === 0 && c.place()?.toCheck === 0);
    c.serve = async () => {
      writeFileSync(path.join(data, 'state', 'locations.last-good.json'), readFileSync(path.join(data, 'locations.json')));
      const app = createApp({ basePath: '/', accounts: c.accounts, db: c.db, config: c.config, getState: () => ({ parts: [], reports: {} }), log: c.log });
      const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
      cleanup(t, () => { server.closeAllConnections(); server.close(); });
      return `http://127.0.0.1:${server.address().port}/`;
    };
    return c;
  }

  test('looking changes nothing, applying twice enters nothing twice, and the old folder stays as it was', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 30; i += 1) c.file('gate', T + i * 60_000);
    for (let i = 0; i < 5; i += 1) c.file('חניה מזרח', T + i * 60_000);
    for (const f of [['gate', 'Thumbs.db'], ['readme.txt']]) writeFileSync(path.join(c.old, ...f), 'x');
    writeFileSync(c.file('gate', T + 40 * 60_000), '');
    c.file('gate', T + 50 * 60_000, { written: T + 400 * DAY });
    const before = c.picture();
    const data = c.picture(c.config.dataDir);
    const input = { recordings: c.old, streams: c.json('streams.json', [{ id: 'gate', name: 'שער', ip: '239.5.5.5', port: 5001 }]) }; // clean-ok: a made-up multicast address
    const plan = await c.work.look(input);
    const report = reportOf(plan);
    assert.deepEqual(c.picture(c.config.dataDir), data);
    for (const n of ['recordings', 'sources', 'locations', 'takeovers']) assert.equal(await c.db[n].countDocuments(), 0, n);
    const [gate, parking] = ['gate', 'חניה מזרח'].map((old) => plan.folder.cameras.find((x) => x.old === old));
    assert.deepEqual([gate.files, gate.isNew, gate.unknown, gate.empty, gate.byName, plan.folder.unknown], [32, 32, 1, 1, 2, 1]);
    assert.equal(parking.camera.gone, true);
    for (const x of ['שער', 'Files: 37', 'empty files: 1', 'no longer in the list', '2026-07-15']) assert.ok(report.includes(x), `${x}\n${report}`);

    assert.deepEqual(await c.work.apply(plan), { cameras: 1, linked: 0, users: 0, recordings: 37 });
    const late = c.file('gate', T + 60 * 60_000);
    assert.deepEqual(await c.take(input), { cameras: 0, linked: 0, users: 0, recordings: 1 });
    assert.equal(await c.db.recordings.countDocuments(), 38);
    rmSync(late);
    await c.go();
    await c.checked();
    await c.mover.stop();
    // Making and removing a file here changed the time of its folder, which is not in this picture.
    assert.deepEqual(c.picture(), before);
    const { value } = await c.documents.read('cameras');
    assert.deepEqual([value.length, value[0].enabled, value[0].legacyIds, value[0].slug], [1, false, ['gate'], 'gate']);
  });

  test('each file is measured: length, true time, damaged ones, and those whose time was lost', async (t) => {
    const c = await create(t);
    const W = at('2026-12-18T06:00:00Z');
    const summer = c.file('a', T); const winter = c.file('a', W);
    const october = ['2026-10-24T22:30:00Z', '2026-10-24T23:30:00Z'].map(at);
    c.file('first', october[0]); c.file('second', october[1]);
    const lost = c.file('a', T + 600_000, { written: at('2027-03-03T03:03:03Z') });
    const cut = path.join(c.dir, 'cut.mp4'); writeFileSync(cut, readFileSync(film).subarray(0, 40_000));
    const bad = c.file('a', T + 1_200_000, { from: cut });
    const empty = c.file('a', T + 1_800_000); writeFileSync(empty, '');
    await c.take({ recordings: c.old });
    await c.go();
    await c.checked();
    const of = (f) => c.db.recordings.findOne({ relPath: path.relative(c.old, f).replaceAll('\\', '/') });
    for (const [f, start] of [[summer, T], [winter, W], [lost, T + 600_000]]) {
      const e = await of(f);
      assert.equal(e.state, 'stored');
      assert.ok(Math.abs(e.durationMs - 4000) < 150 && Math.abs(e.startUtc.getTime() - start) < 150, `${f}: ${e.startUtc.toISOString()} ${e.durationMs}`);
      assert.deepEqual([e.video.codec, e.video.width, e.hasAudio], ['h264', 320, true]);
    }
    assert.deepEqual([(await of(summer)).legacy.timeBy, (await of(lost)).legacy.timeBy], ['file', 'name']);
    for (const [i, name] of ['first', 'second'].entries()) assert.ok(Math.abs((await c.db.recordings.findOne({ folder: name })).startUtc.getTime() - october[i]) < 150, name);
    assert.deepEqual([(await of(bad)).state, (await of(empty)).state], ['quarantined', 'quarantined']);
    assert.deepEqual(c.errors, []);
  });

  test('stopped halfway, it goes on without losing or doubling anything', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 60; i += 1) c.file(`cam${i % 3}`, T + i * 60_000);
    const plan = await c.work.look({ recordings: c.old });
    let n = 0;
    await assert.rejects(c.work.apply(plan, () => { if ((n += 1) === 2) throw new Error('the power failed'); }), /power/);
    assert.equal(await c.db.recordings.countDocuments(), 20);
    assert.equal((await c.take({ recordings: c.old })).recordings, 40);
    assert.equal((await c.documents.read('locations')).value.filter((l) => l.readOnly).length, 1);
    await c.go();
    await waitFor('some to be checked', async () => await c.db.recordings.countDocuments({ unchecked: true }) < 50);
    await c.mover.stop();
    t.diagnostic(`${await c.db.recordings.countDocuments({ unchecked: true })} of 60 were left for the second start`);
    await c.go();
    await c.checked();
    assert.equal(await c.db.recordings.countDocuments({ state: 'stored', 'video.codec': 'h264' }), 60);
    assert.equal(await c.db.sources.countDocuments(), 3, 'each camera exists once');
  });

  test('a cleanup tool may empty the old folder; anything else is asked about', async (t) => {
    const c = await create(t);
    const files = Array.from({ length: 20 }, (_, i) => c.file(`cam${i % 2}`, T + i * DAY));
    await c.take({ recordings: c.old });
    await c.go();
    await c.checked();
    const compare = async () => { await waitFor('the one before', () => !c.place().comparing && c.place().lastCheck); const { lastCheck } = c.place(); c.mover.compare(c.place().id); await waitFor('the comparison', () => c.place().lastCheck?.at !== lastCheck?.at && !c.place().comparing); return c.place(); };
    const missing = () => c.db.recordings.countDocuments({ state: 'missing' });
    for (const f of files.slice(0, 12)) rmSync(f);
    assert.equal((await compare()).tooMany, null);
    await waitFor('the marks', async () => await missing() === 12);
    rmSync(files[15]); rmSync(files[16]);                        // from the middle
    const { tooMany } = await compare();
    assert.deepEqual([tooMany.missing, tooMany.checked], [2, 8]);
    assert.equal(await missing(), 12);
    c.mover.confirmMissing(c.place().id, tooMany.token);
    await waitFor('the marks', async () => await missing() === 14);
    // An unplugged disk can leave an empty folder behind.
    const away = `${c.old}-away`;
    renameSync(c.old, away); mkdirSync(c.old);
    assert.equal((await compare()).tooMany?.missing, 6);
    assert.equal(await missing(), 14);
    rmSync(c.old, { recursive: true });
    await waitFor('the state', () => c.place().state === 'unreachable');
    renameSync(away, c.old);
    await waitFor('the return', () => c.place().state === 'ok');
    assert.equal((await compare()).tooMany, null);
    assert.equal(await missing(), 14);
    assert.deepEqual(readdirSync(c.old).sort(), ['cam0', 'cam1'], 'no marker was made');
  });

  test('cameras are linked, added switched off, or refused with a reason', async (t) => {
    const mine = camera(5001, { slug: 'mine' });
    const c = await create(t, { cameras: [mine] });
    const streams = [
      { id: 'same', ip: '127.0.0.1', port: 5001 }, { id: 'שער צפוני', name: 'שער', ip: '239.5.5.5', port: 5002 }, { id: 'mine', ip: '239.5.5.6', port: 5002 }, // clean-ok: made-up multicast addresses
      { id: 'twice', ip: '239.5.5.5', port: 5002 }, { id: 'same', ip: '127.0.0.1', port: 1 }, { id: 'bad', ip: 'nowhere', port: 5003 }, { id: 'port', ip: '239.5.5.7', port: 99999 }, { name: 'x' }, null, // clean-ok: made-up
    ];
    c.file('same', T); c.file('שער צפוני', T); c.file('twice', T); c.file('lost', T);
    const input = { streams: c.json('s.json', streams), recordings: c.old };
    const plan = await c.work.look(input);
    const [first] = plan.cameras.add;
    assert.deepEqual(plan.cameras.link.map((x) => [x.old, x.id]), [['same', mine.id], ['twice', first.camera.id]]);
    assert.deepEqual(plan.cameras.add.map((x) => [x.old, x.camera.slug, x.camera.enabled]), [['שער צפוני', 'shar-tzponi', false], ['mine', 'mine-2', false]]);
    assert.deepEqual(plan.cameras.refused.map((x) => x.old), ['same', 'bad', 'port', '', '']);
    await c.work.apply(plan);
    const { value } = await c.documents.read('cameras');
    assert.deepEqual(value.find((x) => x.id === mine.id).legacyIds, ['same']);
    assert.deepEqual(value.find((x) => x.id === first.camera.id).legacyIds, ['שער צפוני', 'twice']);
    const ownerOf = async (folder) => (await c.db.recordings.findOne({ folder })).sourceId;
    assert.deepEqual([await ownerOf('same'), await ownerOf('twice')], [mine.id, first.camera.id]);
    const again = await c.work.look(input);
    assert.deepEqual([again.cameras.add.length, again.cameras.link.length, again.cameras.known.length], [0, 0, 4]);
    assert.equal(again.folder.cameras.find((x) => x.old === 'lost').camera.id, await ownerOf('lost'));
    assert.ok((await new Recordings(c.db).cameras({ groups: null })).some((x) => x.name === 'lost'));
    for (const bad of ['{', '{}']) { writeFileSync(path.join(c.dir, 'bad.json'), bad); await assert.rejects(c.work.look({ streams: path.join(c.dir, 'bad.json') }), TakeoverError); }
    const inside = path.join(c.dir, 'new', 'inside');
    await assert.rejects(c.work.look({ recordings: inside }), /can not be opened/);
    mkdirSync(inside, { recursive: true });
    await assert.rejects(c.work.look({ recordings: inside }), /inside another folder/);
  });

  test('users come with their role and must choose a new password before anything else', async (t) => {
    const c = await create(t);
    const hash = (p) => bcrypt.hashSync(p, 4).replace(/^\$2[ab]\$/, '$2y$');
    const users = [
      { username: 'Boss', displayName: 'The Boss', role: 'super_admin', passwordHash: hash('old one') }, { username: 'cams', role: 'stream_admin', passwordHash: hash('x9!') }, { username: 'older', role: 'admin', passwordHash: hash('zz') },
      { username: 'lazy', role: 'super_admin', passwordHash: hash('published-one') }, { username: 'same', role: 'stream_admin', passwordHash: hash('same') }, { username: 'odd', role: 'owner', passwordHash: hash('q') },
      { username: 'admin', role: 'super_admin', passwordHash: hash('q') }, { username: 'broken', role: 'admin', passwordHash: 'no hash' }, { username: '<b>', role: 'admin', passwordHash: hash('q') },
    ];
    await c.accounts.addUser({ ...ADMIN, role: 'administrator' });
    const input = { users: c.json('u.json', { users }), standardPasswords: ['published-one', ''] };
    const plan = await c.work.look(input);
    assert.deepEqual(plan.users.add.map((u) => [u.username, u.role]), [['Boss', 'administrator'], ['cams', MANAGER.id], ['older', 'administrator']]);
    assert.deepEqual(plan.users.refused.map((u) => u.username), ['lazy', 'same', 'odd', 'broken', '<b>']);
    assert.doesNotMatch(reportOf(plan), /\$2|published-one/);
    await c.work.apply(plan);
    assert.equal((await c.work.look(input)).users.known.length, 4);

    const url = await c.serve();
    const ask = async (cookie, p, body) => { const r = await fetch(url + p, body ? { method: 'POST', headers: { cookie, 'x-archivon': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { cookie } }); return { status: r.status, ...await r.json().catch(() => ({})) }; };
    const cookie = await signIn(url, { username: 'boss', password: 'old one' }); // clean-ok: made-up
    assert.equal((await ask(cookie, 'api/me')).user.mustChange, true);
    for (const p of ['api/cameras', 'api/users', 'api/status', 'api/status/live', 'api/overview', 'api/playlist.m3u8', 'api/segment/000000000000000000000000.ts', 'api/diagnostics/report', 'api/alerts/count']) assert.equal((await ask(cookie, p)).error, 'password-change', p);
    for (const p of ['api/users/add', 'api/settings/save', 'api/users/password']) assert.equal((await ask(cookie, p, { username: 'boss' })).error, 'password-change', p);
    const choose = (who, before, after) => ask(who, 'api/password', { before, after });
    assert.equal((await choose(cookie, 'old one', 'old one')).error, 'password-same');
    assert.equal((await choose(cookie, 'old one', 'short')).error, 'password-short');
    assert.equal((await choose(cookie, 'old one', 'a new one of my own')).status, 200);
    await assert.rejects(signIn(url, { username: 'boss', password: 'old one' })); // clean-ok: made-up
    const fresh = await signIn(url, { username: 'boss', password: 'a new one of my own' }); // clean-ok: made-up
    assert.equal((await ask(fresh, 'api/users')).status, 200);
    // An administrator can ask for the same from anybody.
    await ask(fresh, 'api/users/password', { username: 'cams', password: 'given by the boss', mustChange: true }); // clean-ok: made-up
    const cams = await signIn(url, { username: 'cams', password: 'given by the boss' }); // clean-ok: made-up
    assert.equal((await ask(cams, 'api/sources')).error, 'password-change');
    await choose(cams, 'given by the boss', 'my very own word');
    assert.equal((await ask(await signIn(url, { username: 'cams', password: 'my very own word' }), 'api/sources')).status, 200); // clean-ok: made-up
    assert.deepEqual(c.errors, []);

    const r = await c.work.undo();
    assert.deepEqual([r.users, r.kept.length], [1, 2], 'who has chosen a password stays');
    assert.deepEqual((await c.accounts.users()).map((u) => u.username), ['admin', 'boss', 'cams']);
  });

  test('undo removes exactly what came in', async (t) => {
    const mine = camera(5001, { slug: 'mine' });
    const c = await create(t, { cameras: [mine] });
    await c.db.sources.insertOne({ _id: mine.id, slug: 'mine', name: mine.name, groups: [] });
    await c.db.recordings.insertOne({ origin: 'mine/x/1.ts', sourceId: mine.id, slug: 'mine', state: 'indexed', work: true, container: 'mpegts', startUtc: new Date(T), endUtc: new Date(T + 1), size: 1, enteredAt: new Date(T) });
    const state = async () => JSON.stringify([(await c.documents.read('cameras')).value, (await c.documents.read('locations')).value, await c.db.sources.find().sort({ _id: 1 }).toArray(), await c.db.recordings.find().toArray(), (await c.accounts.users()).map((u) => u.username)]);
    const was = await state();
    for (const name of ['same', 'gone', 'next']) for (let i = 0; i < 5; i += 1) c.file(name, T + i * 60_000);
    const picture = c.picture();
    const streams = c.json('s.json', [{ id: 'same', ip: '127.0.0.1', port: 5001 }, { id: 'next', ip: '127.0.0.1', port: 5002 }, { id: 'used', ip: '127.0.0.1', port: 5003 }]);
    await c.take({ recordings: c.old, streams, users: c.json('u.json', [{ username: 'x1', role: 'admin', passwordHash: bcrypt.hashSync('abc-x', 4) }]) });
    assert.notEqual(await state(), was);
    assert.deepEqual(await c.work.undo(), { recordings: 15, cameras: 2, users: 1, kept: [] });
    assert.equal(await state(), was);
    assert.deepEqual(c.picture(), picture);
    // A camera that somebody switched on stays.
    await c.take({ streams });
    await c.documents.save('cameras', (await c.documents.read('cameras')).version, (l) => l.map((x) => (x.slug === 'used' ? { ...x, enabled: true } : x)), { username: 'x' });
    const r = await c.work.undo();
    assert.deepEqual([r.cameras, r.kept.length], [1, 1]);
    assert.deepEqual((await c.documents.read('cameras')).value.map((x) => [x.slug, x.legacyIds]), [['mine', undefined], ['used', undefined]]);
  });

  test('old files are repacked for the browser, and damaged ones are refused', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 30; i += 1) c.file('gate', T + i * 4000);
    const bad = path.join(c.dir, 'bad.mp4'); writeFileSync(bad, 'ffconcat version 1.0\nfile four.mp4\n');
    c.file('gate', T + 900_000, { from: bad });
    await c.take({ recordings: c.old });
    await c.accounts.addUser({ ...ADMIN, role: 'administrator' });
    const url = await c.serve();
    const cookie = await signIn(url, ADMIN);
    const entries = await c.db.recordings.find().sort({ startUtc: 1 }).toArray();
    const get = (e, options = {}) => fetch(`${url}api/segment/${e._id}.ts`, { headers: { cookie }, ...options });
    const all = await Promise.all(entries.slice(0, 30).map(async (e) => { const r = await get(e); return [r.status, r.headers.get('content-type'), Buffer.from(await r.arrayBuffer())]; }));
    assert.ok(all.every(([s, type, data]) => s === 200 && type === 'video/mp2t' && data[0] === 0x47 && data.length % 188 === 0));
    const out = path.join(c.dir, 'out.ts'); writeFileSync(out, all[0][2]);
    const { stdout } = await run('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,nb_read_packets', '-of', 'csv=p=0', out], { windowsHide: true });
    assert.match(stdout, /h264,100/); assert.match(stdout, /aac/);
    assert.equal((await get(entries[30])).status, 422);
    const left = new AbortController();
    const some = entries.slice(0, 20).map((e) => get(e, { signal: left.signal }).catch(() => {}));
    setTimeout(() => left.abort(), 50);
    await Promise.all(some);
    const next = await get(entries[0]);
    assert.deepEqual([next.status, (await next.arrayBuffer()).byteLength], [200, all[0][2].length], 'browsers that left hold up nobody');
    assert.equal((await fetch(`${url}api/segment/${entries[0]._id}.ts`)).status, 401);
    rmSync(path.join(c.old, entries[5].relPath));
    assert.equal((await get(entries[5])).status, 404);
    assert.deepEqual(c.errors, []);
  });

  test('never more than the allowed number are repacked at the same time', async () => {
    const r = new Repacker({ ffmpegDir: null, atOnce: 3 });
    const sink = () => Object.assign(new Writable({ write(_, __, done) { done(); } }), { set() {} });
    await Promise.all(Array.from({ length: 12 }, () => r.send(film, sink(), new AbortController().signal)));
    assert.deepEqual([r.most, r.running], [3, 0]);
  });

  test('while both systems recorded, every minute is shown once', async (t) => {
    const c = await create(t);
    const entry = (i, container, state = 'stored', shift = 0) => ({ origin: `${container}${i}`, sourceId: 'x', state, container, startUtc: new Date(T + i * 60_000 + shift), endUtc: new Date(T + (i + 1) * 60_000 + shift), durationMs: 60_000, size: 1, enteredAt: new Date(T) });
    await c.db.recordings.insertMany([...Array.from({ length: 10 }, (_, i) => entry(i, 'mp4', 'stored', 7000)), ...Array.from({ length: 10 }, (_, i) => entry(i + 5, 'mpegts', i === 2 ? 'quarantined' : 'stored')), { ...entry(20, 'mp4'), video: { codec: 'mpeg2video' } }]);
    const list = await new Recordings(c.db).find('x', T, T + 3_600_000, Date.now());
    assert.deepEqual(list.filter((s) => s.kind === 'ok').map((s) => Math.floor((s.start - T) / 60_000)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], 'the old one fills the place of the damaged new one');
    assert.equal(list.at(-1).kind, 'foreign');
  });

  test('100,000 entries: the timeline of a day and the list of unchecked files stay fast', async (t) => {
    const c = await create(t);
    const make = (cam, i) => ({ origin: `old/f/${cam}/${i}`, sourceId: `cam${cam}`, slug: `c${cam}`, state: 'stored', container: 'mp4', ...(i % 50 === 0 ? { unchecked: true } : {}), locationId: 'f', folder: `c${cam}`, relPath: `c${cam}/${i}.mp4`, size: 1e7, startUtc: new Date(T + i * 60_000), endUtc: new Date(T + (i + 1) * 60_000), durationMs: 60_000, enteredAt: new Date(T), legacy: { writtenMs: 1 } });
    for (let cam = 0; cam < 5; cam += 1) for (let i = 0; i < 20_000; i += 10_000) await c.db.recordings.insertMany(Array.from({ length: 10_000 }, (_, k) => make(cam, i + k)));
    const begin = performance.now();
    const day = await new Recordings(c.db).find('cam3', T + 5 * DAY, T + 6 * DAY, Date.now());
    const ms = performance.now() - begin;
    assert.ok(day.length >= 1440 && day.length <= 1442, String(day.length));
    const { executionStats } = await c.db.recordings.find({ locationId: 'f', unchecked: true }).sort({ _id: 1 }).limit(20).explain('executionStats');
    assert.ok(executionStats.totalDocsExamined <= 40, `${executionStats.totalDocsExamined} entries were read to find 20`);
    t.diagnostic(`one day out of 100,000 entries took ${ms.toFixed(0)} ms`);
    assert.ok(ms < 1500);
  });

  test('the command asks before it does anything, and shows no password', async (t) => {
    const c = await create(t);
    for (let i = 0; i < 3; i += 1) c.file('gate', T + i * 60_000);
    const file = c.json('app.json', c.raw);
    const users = c.json('u.json', [{ username: 'old1', role: 'admin', passwordHash: bcrypt.hashSync('the-standard-one', 4) }, { username: 'old2', role: 'admin', passwordHash: bcrypt.hashSync('good', 4) }]);
    const command = (args, input) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'tools', 'takeover.js'), ...args], { windowsHide: true, env: { ...process.env, ARCHIVON_CONFIG: file, ARCHIVON_DATABASE: '' } });
      let out = '';
      for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
      child.stdin.end(input);
      child.on('close', (code) => resolve({ code, out }));
    });
    const args = ['--recordings', c.old, '--users', users];
    assert.match((await command([], '')).out, /--recordings/);
    const look = await command(args, 'the-standard-one\n');
    assert.equal(look.code, 0, look.out);
    assert.match(look.out, /Nothing was changed\. Add --apply/);
    assert.match(look.out, /old1: it still has a standard password/);
    assert.ok(!look.out.includes('the-standard-one') && !look.out.includes('$2'));
    assert.match((await command([...args, '--apply'], 'the-standard-one\nno\n')).out, /Nothing was changed\.\s*$/);
    assert.equal(await c.db.recordings.countDocuments(), 0);
    assert.match((await command([...args, '--apply'], 'the-standard-one\ntakeover\n')).out, /Done: 3 recordings, 0 cameras added, 0 linked, 1 users/);
    assert.ok(readdirSync(path.join(c.config.dataDir, 'reports')).length >= 1);
    assert.match((await command(['--undo'], '\n')).out, /Nothing was changed/);
    assert.match((await command(['--undo'], 'undo\n')).out, /Removed: 3 recordings, 0 cameras, 1 users/);
    const wrong = await command(['--recordings', path.join(c.dir, 'nothing')], '');
    assert.deepEqual([wrong.code, /can not be opened/.test(wrong.out), wrong.out.includes('    at ')], [1, true, false]);
    assert.ok(existsSync(c.old));
  });
});
