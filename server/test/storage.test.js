import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MongoClient } from 'mongodb';
import { Indexer } from '../src/indexer/indexer.js';
import { nameFor } from '../src/mover/location.js';
import { Mover } from '../src/mover/mover.js';
import { removeWorkCopy } from '../src/mover/remove-work-copy.js';
import { parseConfig } from '../src/shared/config.js';
import { camera, cleanup, recordings, settings, startDatabase, tempDir, waitFor } from './helpers.js';

const INDEXER = { passMs: 300, soonMs: 20, unreportedMs: 200 };
const LOCATION = { idleMs: 100, verifyMs: 200, retryMs: [150, 300, 600], usageMs: 100, totalMs: 100, firstCheckMs: 3_600_000 };
const MOVER = { listMs: 150, statusMs: 100 };
const FOLDER = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const RUN = '20261218T100000000Z';
const START = Date.parse('2026-12-18T10:00:00Z');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const stored = (root) => (existsSync(root) ? recordings(root) : []);
/** The same file through Windows file sharing. It counts as another disk, so files must be copied. */
const shared = (p) => `\\\\localhost\\${p.replace(':', '$')}`; // clean-ok: this computer itself

describe('indexing and storage', { concurrency: 5 }, () => {
  let db;
  let sample;
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    db = await startDatabase(suite);
    sample = path.join(tempDir(suite), 'sample.ts');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mpegts', sample], { windowsHide: true });
  });

  /** A working folder, a storage folder and a database of their own. Nothing runs before `go`. */
  async function create(t, { root = (dir) => path.join(dir, 'recordings'), location = {}, uri, locations, checkMs } = {}) {
    const dir = tempDir(t);
    const config = parseConfig(JSON.stringify({ ...settings(), recorder: { minFreeGb: 0 }, database: { uri: uri ?? db.uri(`t${randomUUID().slice(0, 8)}`) } }), path.join(dir, 'app.json'));
    if (checkMs) config.storage.checkHours = checkMs / 3_600_000;
    const client = new MongoClient(config.database.uri, { serverSelectionTimeoutMS: 30_000 });
    cleanup(t, () => client.close());
    const c = { mongo: client, dir, config, work: config.recorder.workDir, root: path.join(dir, 'recordings'), db: client.db().collection('recordings'), lines: [], camera: camera(5000, { slug: 'gate' }) };
    c.list = locations ?? [{ id: FOLDER, name: 'Main', root: root(dir), default: true }];
    c.save = (list) => writeFileSync(path.join(dir, 'locations.json'), JSON.stringify(list));
    c.save(c.list);
    c.cameras = (list) => writeFileSync(path.join(dir, 'state', 'sources.last-good.json'), JSON.stringify(list));
    mkdirSync(path.join(dir, 'state'));
    c.cameras([c.camera]);
    const write = (a, b) => c.lines.push(b ?? (a instanceof Error ? a.message : a));
    const log = { info: write, warn: write, error: write };

    c.origin = (i, slug = 'gate') => `${slug}/${RUN}/${new Date(START + i * 60_000).toISOString().replace(/[-:]/g, '').slice(0, 15)}.ts`;
    /** Puts a finished file into the working folder. Each one is a little different. */
    c.put = (i, { slug = 'gate', from = sample, lateMs = 0 } = {}) => {
      const origin = c.origin(i, slug);
      const file = path.join(c.work, ...origin.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      copyFileSync(from, file);
      if (from === sample) {
        const extra = Buffer.alloc(188, 0xff);
        extra.set([0x47, 0x1f, 0xff, 0x10]);                     // an empty packet, which players skip
        extra.writeUInt32BE(i, 8);
        appendFileSync(file, extra);
      }
      const at = new Date(START + i * 60_000 + 4000 + lateMs);   // the last write
      utimesSync(file, at, at);
      return { origin, file, sourceId: c.camera.id, slug, startMs: START + i * 60_000, endMs: START + i * 60_000 + 4000, cutOff: false };
    };
    c.go = async () => {
      const indexer = new Indexer({ config, log, timing: INDEXER });
      const mover = new Mover({ config, log, timing: MOVER, locationTiming: { ...LOCATION, ...location } });
      Object.assign(c, { indexer, mover });
      indexer.on('entered', () => mover.entered());
      mover.on('moved', () => indexer.moved());
      cleanup(t, async () => { await indexer.stop(); await mover.stop(); });
      indexer.start();
      await mover.start();
    };
    c.entry = (origin) => c.db.findOne({ origin });
    c.stored = (n, ms) => waitFor(`${n} stored files`, async () => await c.db.countDocuments({ state: 'stored', work: { $exists: false } }) === n, ms);
    c.place = (id = FOLDER) => c.mover.status().locations.find((l) => l.id === id);
    return c;
  }

  test('a file is checked, entered and moved', async (t) => {
    const c = await create(t);
    await c.go();
    const told = c.put(0, { lateMs: 900 });
    const sum = hash(told.file);
    c.indexer.finished(told);
    await c.stored(1);
    const e = await c.entry(told.origin);
    assert.equal(e.relPath, 'gate/2026-12-18/gate_20261218T120000+0200.ts');
    assert.equal(e.sourceId, c.camera.id);
    assert.equal(e.startUtc.getTime(), START);
    assert.equal(e.endUtc.getTime(), START + 4000);
    assert.deepEqual([e.durationMs, e.localDate, e.hasAudio, e.cutOff], [4000, '2026-12-18', false, false]);
    assert.deepEqual(e.video, { codec: 'h264', width: 320, height: 180, fps: 25 });
    assert.deepEqual(stored(c.root), [path.join(c.root, e.relPath)]);
    assert.equal(hash(stored(c.root)[0]), sum);
    assert.equal(e.size, statSync(stored(c.root)[0]).size);
    assert.deepEqual(recordings(c.work), []);
    assert.ok(existsSync(path.join(c.root, '.nvr-location')));
  });

  test('damaged and empty files are put aside and kept', async (t) => {
    const c = await create(t);
    const [bad, empty] = ['bad.ts', 'empty.ts'].map((f) => path.join(c.dir, f));
    writeFileSync(bad, Buffer.alloc(50_000, 7));
    writeFileSync(empty, '');
    await c.go();
    const a = c.put(0, { from: bad, lateMs: 900 });
    c.put(1, { from: empty });
    c.put(2);
    c.indexer.finished(a);
    await c.stored(1);
    const aside = path.join(c.work, '.quarantine');
    await waitFor('both to be put aside', () => stored(aside).length === 2);
    assert.equal(await c.db.countDocuments({ state: 'quarantined' }), 2);
    assert.equal((await c.entry(a.origin)).startUtc.getTime(), a.startMs);
    await waitFor('the count', () => c.indexer.status().quarantine === 2);
    assert.equal(stored(c.root).length, 1);
  });

  test('a file that is still being written is left alone', async (t) => {
    const c = await create(t);
    const { file, origin } = c.put(0);
    // FFmpeg holds its file in the same way: open, and not to be renamed.
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${file}', 'Open', 'ReadWrite', 'ReadWrite'); 'ready'; [void][Console]::In.ReadLine(); $f.Close()`], { windowsHide: true });
    cleanup(t, () => holder.kill());
    await once(holder.stdout, 'data');
    await c.go();
    await wait(1200);                                            // several passes
    assert.equal(await c.entry(origin), null);
    holder.stdin.write('\n');
    await c.stored(1);
    assert.equal((await c.entry(origin)).cutOff, null, 'nobody said how it ended');
  });

  // Each file stands for a stop after one step.
  test('after a stop at any step the work is continued, and nothing is lost or doubled', async (t) => {
    const c = await create(t);
    const files = Array.from({ length: 7 }, (_, i) => c.put(i));
    const sums = files.map((f) => hash(f.file));
    const size = statSync(files[0].file).size;
    const place = (i) => ({ locationId: FOLDER, ...nameFor({ slug: 'gate', startUtc: new Date(files[i].startMs) }) });
    const target = (i) => path.join(c.root, place(i).relPath);
    const entry = (i, over) => ({
      origin: files[i].origin, sourceId: c.camera.id, slug: 'gate', size, state: 'indexed', work: true, wanted: null,
      startUtc: new Date(files[i].startMs), endUtc: new Date(files[i].endMs), localDate: '2026-12-18', durationMs: 4000, ...over,
    });
    await c.db.insertMany([                                      // 0 was not entered yet
      entry(1),
      entry(2, place(2)),                                        // a place was reserved
      entry(3, place(3)),                                        // half copied
      entry(4, place(4)),                                        // copied, not noted
      entry(5, place(5)),                                        // renamed, not noted
      entry(6, { ...place(6), state: 'stored' }),                // noted, the working copy is still there
    ]);
    mkdirSync(path.dirname(target(0)), { recursive: true });
    writeFileSync(`${target(3)}.partial`, 'half');
    copyFileSync(files[4].file, target(4));
    renameSync(files[5].file, target(5));
    copyFileSync(files[6].file, target(6));
    await c.go();
    await c.stored(7);
    assert.equal(await c.db.countDocuments(), 7);
    assert.deepEqual(stored(c.root), files.map((_, i) => target(i)).sort());
    assert.deepEqual(files.map((_, i) => hash(target(i))), sums);
    assert.deepEqual(recordings(c.work), []);
  });

  for (const [way, root] of Object.entries({ renaming: undefined, 'copying through file sharing': (dir) => shared(path.join(dir, 'recordings')) })) {
    test(`killed again and again while ${way}: every file arrives once, unchanged`, async (t) => {
      if (root && !existsSync(shared(process.env.TEMP))) { t.skip('this computer does not share its disk'); return; }
      const c = await create(t, { root });
      const files = Array.from({ length: 120 }, (_, i) => c.put(i));
      const sums = files.map((f) => hash(f.file)).sort();
      const setup = path.join(c.dir, 'stack.json');
      writeFileSync(setup, JSON.stringify({ config: c.config, timing: INDEXER, locationTiming: LOCATION }));
      const done = async () => await c.db.countDocuments({ state: 'stored', work: { $exists: false } }) === files.length;
      let kills = 0;
      while (kills < 60 && !await done()) {
        const child = spawn(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'stack.js'), setup], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
        const ended = once(child, 'exit');
        cleanup(t, () => child.kill('SIGKILL'));
        const { length } = stored(c.root);
        // Long enough to get something done, and then at a random moment.
        await waitFor('some progress', async () => stored(c.root).length > length + 10 || done(), 30_000);
        await wait(Math.random() * 60);
        child.kill('SIGKILL');
        await ended;
        kills += 1;
      }
      assert.ok(kills >= 3, `only ${kills} kills`);
      const arrived = stored(c.root);
      assert.deepEqual(arrived.map(hash).sort(), sums);
      assert.deepEqual((await c.db.find().toArray()).map((e) => path.join(c.root, e.relPath)).sort(), arrived);
      assert.deepEqual(recordings(c.work), []);
    });
  }

  test('the database is down for a while: files wait and are entered later', async (t) => {
    const own = await startDatabase(t);
    const c = await create(t, { uri: own.uri('x') });
    await c.go();
    c.indexer.finished(c.put(0));
    await c.stored(1, 30_000);
    await own.stop();
    const told = c.put(1, { lateMs: 900 });
    c.indexer.finished(told);
    c.put(2);
    await waitFor('the problem', () => c.indexer.status().problems.includes('database') && c.mover.status().problems.includes('database'), 30_000);
    assert.equal(recordings(c.work).length, 2);
    assert.equal(c.indexer.status().waiting.files, 2);
    await own.start();
    await c.stored(3, 60_000);
    assert.equal((await c.entry(told.origin)).startUtc.getTime(), told.startMs, 'the exact time was remembered');
    await waitFor('no problems', () => !c.indexer.status().problems.length && !c.mover.status().problems.length);
    for (const text of [/can not be used, files wait in/, /nothing is moved/]) assert.equal(c.lines.filter((l) => text.test(l)).length, 1, 'reported once');
  });

  test('Archivon starts before the database does, as can happen when Windows starts', async (t) => {
    const own = await startDatabase(t);
    await own.stop();
    const c = await create(t, { uri: own.uri('x') });
    c.put(0);
    await c.go();
    await waitFor('the problem', () => c.indexer.status().problems.includes('database') && c.mover.status().problems.includes('database'), 30_000);
    await wait(4000);                                            // some more failures
    await own.start();
    await c.stored(1, 30_000);
    assert.deepEqual([c.indexer.status().problems, c.mover.status().problems], [[], []]);
  });

  test('the storage folder is away for a while: files wait and then move', async (t) => {
    const c = await create(t);
    c.put(0);
    await c.go();
    await c.stored(1);
    renameSync(c.root, `${c.root}-away`);
    await waitFor('the state', () => c.place().state === 'unreachable');
    const { origin } = c.put(1);
    await waitFor('the entry', () => c.entry(origin));
    await wait(700);                                             // several tries
    assert.equal(recordings(c.work).length, 1);
    assert.ok(!existsSync(c.root), 'the folder must not be made again');
    renameSync(`${c.root}-away`, c.root);
    await c.stored(2);
    assert.equal(c.place().state, 'ok');
  });

  test('a working copy is removed only when the stored one is complete', async (t) => {
    const dir = tempDir(t);
    const [work, good, short] = ['work.ts', 'good.ts', 'short.ts'].map((f) => path.join(dir, f));
    writeFileSync(work, 'x'.repeat(100)); writeFileSync(good, 'x'.repeat(100)); writeFileSync(short, 'x'.repeat(99));
    await assert.rejects(removeWorkCopy(work, short, 100), /kept/);
    await assert.rejects(removeWorkCopy(work, path.join(dir, 'none.ts'), 100));
    await assert.rejects(removeWorkCopy(work, work, 100), /kept/, 'a file is not its own copy');
    assert.ok(existsSync(work));
    await removeWorkCopy(work, good, 100);
    assert.ok(!existsSync(work) && existsSync(good));
  });

  test('files that were entered just before the stop are still moved', async (t) => {
    const c = await create(t, { location: { idleMs: 60_000 } });
    await c.go();
    await waitFor('the folder', () => c.place()?.state === 'ok');
    await wait(300);
    c.mover.entered = () => {};                                  // the message comes too late
    for (let i = 0; i < 8; i += 1) c.indexer.finished(c.put(i));
    await waitFor('the entries', async () => await c.db.countDocuments() === 8);
    assert.equal(await c.db.countDocuments({ state: 'stored' }), 0);
    await c.mover.stop();
    assert.equal(await c.db.countDocuments({ state: 'stored', work: { $exists: false } }), 8);
    assert.deepEqual(recordings(c.work), []);
  });

  test('a changed camera list reaches the database without any new file', async (t) => {
    const c = await create(t);
    await c.go();
    const sources = c.db.db.collection('sources');
    await waitFor('the camera', () => sources.findOne({ _id: c.camera.id }));
    c.cameras([{ ...c.camera, name: 'New name', groups: ['secret'] }]);
    await waitFor('the change', async () => { const s = await sources.findOne({ _id: c.camera.id }); return s.name === 'New name' && s.groups.includes('secret'); });
  });

  test('a name that exists is never overwritten', async (t) => {
    const c = await create(t);
    const told = c.put(0);
    const taken = path.join(c.root, 'gate', '2026-12-18', 'gate_20261218T120000+0200.ts');
    mkdirSync(path.dirname(taken), { recursive: true });
    writeFileSync(taken, 'somebody else wrote this');
    await c.go();
    c.indexer.finished(told);
    await waitFor('the move', async () => { const r = await c.entry(told.origin); return r?.state === 'stored' && !r.work; });
    assert.equal(readFileSync(taken, 'utf8'), 'somebody else wrote this');
    assert.equal((await c.entry(told.origin)).relPath, 'gate/2026-12-18/gate_20261218T120000+0200-2.ts');
  });

  test('a camera can have a folder of its own, and without that folder it uses the default', async (t) => {
    const c = await create(t);
    const second = { id: OTHER, name: 'Second', root: path.join(c.dir, 'second') };
    c.save([...c.list, second]);
    c.cameras([c.camera, camera(5001, { slug: 'yard', location: OTHER })]);
    c.put(0); c.put(0, { slug: 'yard' });
    await c.go();
    await c.stored(2);
    assert.equal(stored(second.root).length, 1);
    c.save(c.list);
    await waitFor('one folder', () => c.mover.status().locations.length === 1);
    c.put(1, { slug: 'yard' });
    await c.stored(3);
    assert.equal(stored(c.root).length, 2);
    c.save([{ ...c.list[0], root: 'x' }]);
    await waitFor('the mistake', () => c.mover.status().problems.includes('locations-invalid'));
    assert.equal(c.place().state, 'ok');
  });

  test('deleted files are marked, and count again when they are back', async (t) => {
    const c = await create(t, { checkMs: 400, location: { firstCheckMs: 0 } });
    for (let i = 0; i < 20; i += 1) c.put(i);
    await c.go();
    await c.stored(20);
    const files = stored(c.root);
    // All at once, as far as the comparison can see: each is below the limit of 20 %.
    renameSync(files[3], path.join(c.dir, 'kept.ts'));
    rmSync(files[7]); rmSync(files[11]);
    writeFileSync(path.join(path.dirname(files[0]), 'stranger.ts'), 'not ours');
    await waitFor('three missing', async () => await c.db.countDocuments({ state: 'missing' }) === 3);
    const missing = (await c.db.find({ state: 'missing' }).toArray()).map((e) => path.join(c.root, e.relPath)).sort();
    assert.deepEqual(missing, [files[3], files[7], files[11]].sort());
    assert.equal(await c.db.countDocuments({ state: 'stored' }), 17);
    await waitFor('the figures', () => c.place().missing === 3 && c.place().unknown === 1);
    renameSync(path.join(c.dir, 'kept.ts'), files[3]);
    await waitFor('its return', async () => await c.db.countDocuments({ state: 'missing' }) === 2);
    // Entries of files that are missing for long go, and nothing else.
    await c.db.updateMany({ state: 'missing' }, { $set: { missingSince: new Date(Date.now() - 31 * 86_400_000) } });
    await waitFor('the old entries to go', async () => await c.db.countDocuments() === 18);
    assert.equal(stored(c.root).length, 19, 'no file was touched');
  });

  test('many missing files are marked only after somebody confirmed exactly these', async (t) => {
    const c = await create(t, { location: { firstCheckMs: 3_600_000 } });
    for (let i = 0; i < 10; i += 1) c.put(i);
    await c.go();
    await c.stored(10);
    const files = stored(c.root);
    const compare = async () => { const { lastCheck } = c.place(); c.mover.compare(FOLDER); return waitFor('the comparison', () => c.place().lastCheck?.at !== lastCheck?.at && !c.place().comparing && c.place()); };
    for (const f of files.slice(0, 4)) renameSync(f, path.join(c.dir, path.basename(f)));
    const first = (await compare()).tooMany;
    assert.deepEqual([first.missing, first.checked], [4, 10]);
    // One more disappears after the numbers were shown.
    renameSync(files[4], path.join(c.dir, path.basename(files[4])));
    assert.throws(() => c.mover.confirmMissing(FOLDER, 'other'), { code: 'numbers-changed' });
    c.mover.confirmMissing(FOLDER, first.token);
    const second = await waitFor('new numbers', () => c.place().tooMany?.missing === 5 && c.place().tooMany);
    assert.equal(await c.db.countDocuments({ state: 'missing' }), 0);
    // One comes back, which is no reason to ask again.
    renameSync(path.join(c.dir, path.basename(files[0])), files[0]);
    c.mover.confirmMissing(FOLDER, second.token);
    await waitFor('the marks', async () => await c.db.countDocuments({ state: 'missing' }) === 4);
    assert.deepEqual((await c.db.find({ state: 'missing' }).toArray()).map((e) => path.join(c.root, e.relPath)).sort(), files.slice(1, 5).sort());
    await waitFor('the warning to end', () => c.place().tooMany === null);
    assert.equal(stored(c.root).length, 6, 'no file was touched');
  });

  test('too many missing files, a wrong marker, no marker, or no folder: nothing is marked', async (t) => {
    const c = await create(t, { checkMs: 300, location: { firstCheckMs: 0 } });
    for (let i = 0; i < 10; i += 1) c.put(i);
    await c.go();
    await c.stored(10);
    const marker = path.join(c.root, '.nvr-location');
    const unchanged = async (what) => { await wait(900); assert.equal(await c.db.countDocuments({ state: 'stored' }), 10, what); };

    // The whole day folder at once, so that the comparison never sees only a part.
    const day = path.dirname(stored(c.root)[0]);
    renameSync(day, `${day}-x`);
    await waitFor('the warning', () => c.place().warnings.includes('too-many-missing'));
    await unchanged('too many are missing');
    renameSync(`${day}-x`, day);
    await waitFor('the warning to end', () => !c.place().warnings.includes('too-many-missing'));

    // An unplugged disk can leave an empty folder behind.
    renameSync(c.root, `${c.root}-away`); mkdirSync(c.root);
    await waitFor('the state', () => c.place().state === 'marker-missing');
    await unchanged('no marker');
    assert.deepEqual(readdirSync(c.root), [], 'no new marker may be made');
    writeFileSync(marker, JSON.stringify({ installation: 'other', location: FOLDER }));
    await waitFor('the state', () => c.place().state === 'marker-wrong');
    await unchanged('wrong marker');
    rmSync(c.root, { recursive: true });
    await waitFor('the state', () => c.place().state === 'unreachable');
    await unchanged('no folder');
    renameSync(`${c.root}-away`, c.root);
    await waitFor('the return', () => c.place().state === 'ok');
    await unchanged('all is back');
  });

  test('a folder of an Archivon that is gone can be taken over, and one that was taken off the list comes back by itself', async (t) => {
    const c = await create(t);
    const marker = path.join(c.root, '.nvr-location');
    const kept = path.join(c.root, 'old recording.ts');
    mkdirSync(c.root);
    writeFileSync(kept, 'x');
    writeFileSync(marker, JSON.stringify({ installation: 'gone', location: FOLDER }));
    c.put(0);
    await c.go();
    await waitFor('the state', () => c.place()?.state === 'marker-wrong');
    await wait(500);
    assert.equal(JSON.parse(readFileSync(marker, 'utf8')).installation, 'gone', 'never without being asked');
    await c.mover.adopt(FOLDER);
    await waitFor('the folder', () => c.place()?.state === 'ok');
    await c.stored(1);
    assert.notEqual(JSON.parse(readFileSync(marker, 'utf8')).installation, 'gone');
    assert.equal(readFileSync(kept, 'utf8'), 'x');
    await assert.rejects(c.mover.adopt(FOLDER), { code: 'folder-not-ready' });

    // The same folder again, as after "Remove from the list" and "Add folder".
    c.save([{ ...c.list[0], id: OTHER }]);
    await waitFor('the folder under its new number', () => c.place(OTHER)?.state === 'ok');
    assert.equal(JSON.parse(readFileSync(marker, 'utf8')).location, OTHER);
  });

  test('after a new installation the recordings of the earlier one are found, with their time and camera', async (t) => {
    const cams = [camera(5000, { slug: 'gate', name: 'Gate' }), camera(5001, { slug: 'yard', name: 'Yard' })];
    const a = await create(t);
    a.cameras(cams);
    for (const [i, slug] of [[0, 'gate'], [1, 'gate'], [2, 'yard']]) a.put(i, { slug });
    await a.go();
    await a.stored(3);
    await a.indexer.stop(); await a.mover.stop();
    const was = new Map((await a.db.find().toArray()).map((r) => [r.relPath, r]));
    // Something else in the folder, a damaged file, and one that lost its time while somebody copied it.
    const day = path.join(a.root, ...[...was.values()].find((r) => r.slug === 'gate').folder.split('/'));
    const [bad, moved] = ['gate_20261218T110000+0200.ts', 'gate_20261218T111500+0200.ts'];
    writeFileSync(path.join(day, bad), 'not a video');
    copyFileSync(sample, path.join(day, moved)); utimesSync(path.join(day, moved), new Date(), new Date());
    writeFileSync(path.join(day, 'holiday.ts'), 'x'); mkdirSync(path.join(a.root, 'My pictures')); writeFileSync(path.join(a.root, 'note'), 'x');
    const before = recordings(a.root).map((f) => `${f} ${hash(f)}`);

    const b = await create(t, { root: () => a.root });
    const gate = { ...cams[0], id: '00000000-0000-4000-8000-0000000000b1' };
    b.cameras([gate]);
    await b.go();
    await waitFor('the state', () => b.place()?.state === 'marker-wrong');
    await b.mover.adopt(FOLDER);
    await waitFor('the search', () => b.place().found);
    assert.equal(b.place().found.added, 5, b.lines.join('\n'));
    await waitFor('the measuring', async () => await b.db.countDocuments({ unchecked: true }) === 0);
    const now = new Map((await b.db.find().toArray()).map((r) => [r.relPath, r]));
    for (const [rel, r] of was) {
      const x = now.get(rel);
      assert.deepEqual([x.state, x.slug, x.size, x.durationMs, x.video, x.localDate], ['stored', r.slug, r.size, r.durationMs, r.video, r.localDate], rel);
      assert.ok(Math.abs(x.startUtc - r.startUtc) < 50 && Math.abs(x.endUtc - r.endUtc) < 50, `${x.startUtc - r.startUtc} ms`);
    }
    const at = (name) => [...now].find(([rel]) => rel.endsWith(name))[1];
    assert.equal(at(bad).state, 'quarantined');
    assert.equal(at(moved).startUtc.toISOString(), '2026-12-18T09:15:00.000Z', 'the name counts');
    assert.equal(at('gate_20261218T110000+0200.ts').sourceId, gate.id);
    assert.deepEqual(recordings(a.root).map((f) => `${f} ${hash(f)}`), before, 'no file was changed');

    // "yard" is in no list. When somebody adds it, its recordings belong to it.
    const sources = b.mongo.db().collection('sources');
    const yard = [...now.values()].find((r) => r.slug === 'yard');
    assert.deepEqual((({ slug, found, groups }) => ({ slug, found, groups }))(await sources.findOne({ _id: yard.sourceId })), { slug: 'yard', found: true, groups: [] });
    b.cameras([gate, { ...cams[1], id: '00000000-0000-4000-8000-0000000000b2' }]);
    await waitFor('the camera', async () => (await b.db.findOne({ _id: yard._id })).sourceId === '00000000-0000-4000-8000-0000000000b2');
    await waitFor('the name in the database only to go', async () => await sources.countDocuments({ slug: 'yard' }) === 1);

    // Once more: nothing is entered twice, and new recordings go on.
    b.mover.find(FOLDER);
    await waitFor('the second search', () => !b.place().finding && b.place().found.added === 0);
    assert.equal(await b.db.countDocuments(), 5);
    b.put(30);
    await b.stored(5 - 1 + 1);
  });

  test('a dead server does not hold up the other folder', async (t) => {
    const c = await create(t);
    c.save([...c.list, { id: OTHER, name: 'Dead', root: '\\\\192.0.2.1\\x' }]); // clean-ok: a made-up share
    c.cameras([c.camera, camera(5001, { slug: 'yard', location: OTHER })]);
    c.put(0, { slug: 'yard' });
    for (let i = 0; i < 20; i += 1) c.put(i);
    await c.go();
    // Windows needs 21 s to notice that the server is gone. For a while afterwards it remembers that, and answers at once.
    await c.stored(20, 15_000);
    assert.ok(['unknown', 'unreachable'].includes(c.place(OTHER).state), c.place(OTHER).state);
    await waitFor('the state', () => c.place(OTHER).state === 'unreachable', 40_000);
    assert.equal(recordings(c.work).length, 1);
  });

  test('daily volume, days until full, and the comparison with the cleanup tool', async (t) => {
    const c = await create(t);
    c.save([{ ...c.list[0], cleanupDays: 2 }]);
    const hour = 3_600_000;
    const add = (hoursAgo, size) => c.db.insertOne({ origin: randomUUID(), state: 'stored', locationId: FOLDER, folder: 'x', relPath: randomUUID(), size, startUtc: new Date(Date.now() - hoursAgo * hour - 60_000), endUtc: new Date(Date.now() - hoursAgo * hour) });
    await add(0.5, 1e9);
    await c.go();
    await waitFor('the sum', () => c.place()?.state === 'ok');
    await wait(400);
    assert.equal(c.place().perDay, null, 'half an hour is too little to say anything');
    await add(2, 1e9);
    await waitFor('a figure', () => c.place().perDay !== null);
    assert.ok(Math.abs(c.place().perDay / 24e9 - 1) < 0.02, `${c.place().perDay}`);
    await add(30, 5e9);
    await waitFor('the last 24 hours only', () => Math.abs(c.place().perDay - 2e9) < 1);
    await waitFor('the sum', () => Math.abs((c.place().cleanup?.available ?? 0) - c.place().free - 7e9) < 1);
    const s = c.place();
    assert.equal(s.daysLeft, s.free / 2e9);
    assert.equal(s.cleanup.needed, 4e9);
    assert.equal(s.cleanup.fits, true);
    assert.ok(s.total > s.free && s.free > 0);
    c.save([{ ...c.list[0], cleanupDays: 3000 }]);
    await waitFor('the warning', () => c.place()?.warnings.includes('cleanup-too-late'));
  });
});
