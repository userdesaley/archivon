import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { amountOf, DAY, limitsOf, parseDeletion, printOf } from '../src/shared/deletion.js';
import { deleteRecording } from '../src/mover/delete-recording.js';
import { nameFor } from '../src/mover/location.js';
import { Mover } from '../src/mover/mover.js';
import { Place } from '../src/mover/place.js';
import { ADMIN, camera, cleanup, settings, signIn, startArchivon, startDatabase, tempDir, waitFor as waitLong } from './helpers.js';

const FOLDER = '00000000-0000-4000-8000-00000000000a';
const OLD = '00000000-0000-4000-8000-00000000000b';
const SIZE = 10_000;
const MIN = 60_000;
const waitFor = (what, check, limitMs = 15_000) => waitLong(what, check, limitMs);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** The folder of a day may be removed while it is read. Then once more. */
const filesIn = (root) => { for (let i = 0; ; i += 1) try { return listOf(root); } catch (e) { if (e.code !== 'ENOENT' || i > 20) throw e; } };
const listOf = (root) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).filter((f) => f !== '.nvr-location').sort();
const rulesOf = (more) => { const { rules, issues } = parseDeletion({ on: true, ...more }); assert.deepEqual(issues, undefined); return rules; };
const agreed = (rules, locations = [FOLDER], at = Date.now()) => ({ ...rules, approved: { at, locations, print: printOf(rules) } });

test('rules are checked, and the free space stays sensible for every disk', () => {
  assert.equal(parseDeletion({}).rules.on, false, 'without a file nothing is deleted');
  for (const [bad, field] of [[{ days: 0 }, 'days'], [{ days: 1.5 }, 'days'], [{ freePercent: 60 }, 'freePercent'], [{ freeGb: 0 }, 'freeGb'], [{ cameras: { a: 0 } }, 'cameras'], [{ other: 1 }, 'other'], [null, '']]) assert.equal(parseDeletion(bad).issues[0].field, field, JSON.stringify(bad));
  const rules = parseDeletion({}).rules;
  const gb = (total, min = 5) => { const { from, to } = limitsOf(rules, total * 1e9, min); return [from / 1e9, to / 1e9]; };
  assert.deepEqual([gb(4000), gb(100), gb(30), gb(4000, 400)], [[200, 210], [20, 21], [15, 15.3], [600, 610]]);
  assert.notEqual(printOf(rules), printOf({ ...rules, days: 29 }));
  assert.equal(printOf({ ...rules, cameras: { a: 1, b: 2 } }), printOf({ ...rules, cameras: { b: 2, a: 1 } }));
});

test('only exactly the recorded file can be deleted', async (t) => {
  const root = tempDir(t);
  const place = new Place({ root, id: FOLDER, installation: 'x' });
  const day = path.join(root, 'gate', '2026-12-01');
  mkdirSync(day, { recursive: true });
  const name = 'gate_20261201T100000+0200.ts';
  const put = () => writeFileSync(path.join(day, name), Buffer.alloc(SIZE));
  const entry = (more) => ({ relPath: `gate/2026-12-01/${name}`, slug: 'gate', size: SIZE, state: 'deleting', ...more });
  put();
  writeFileSync(path.join(root, 'secret.ts'), 'x'); mkdirSync(path.join(day, 'gate_20261201T110000+0200.ts'));
  for (const more of [
    { state: 'stored' }, { size: SIZE + 1 }, { slug: 'yard' }, { relPath: '.nvr-location' }, { relPath: 'secret.ts' }, { relPath: `gate/2026-12-01/../../secret.ts` }, { relPath: `gate/../gate/${name}` },
    { relPath: `gate/2026-12-01/x/${name}` }, { relPath: 'gate/2026-12-01/holiday.ts' }, { relPath: 'gate/2026-12-01/gate_20261201T110000+0200.ts', size: 0 }, { relPath: `gate\\2026-12-01\\${name}` },
  ]) assert.equal(await deleteRecording(place, entry(more)), 'changed', JSON.stringify(more));
  assert.equal(await deleteRecording(new Place({ root, id: FOLDER, installation: 'x', readOnly: true }), entry()), 'changed', 'never in a folder of the old system');
  assert.equal(filesIn(root).length, 2);
  assert.equal(await deleteRecording(place, entry()), 'deleted');
  assert.equal(await deleteRecording(place, entry()), 'gone');
  assert.deepEqual(filesIn(root), ['secret.ts']);
});

describe('deleting recordings', { concurrency: 4 }, () => {
  let mongo;
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase(suite); });

  /** A mover with an empty storage folder on a pretended disk of 1 MB: half of it must be free. */
  async function create(t, { state, timing = {}, rules = null } = {}) {
    const dir = tempDir(t);
    const root = path.join(dir, 'recordings');
    const config = parseConfig(JSON.stringify({ ...settings(), recorder: { minFreeGb: 0 }, database: { uri: mongo.uri(`d${randomUUID().slice(0, 8)}`) } }), path.join(dir, 'app.json'));
    const db = new Database(config.database.uri);
    cleanup(t, () => db.close());
    await db.ready();
    const c = { dir, root, config, db, other: 0, back: 0, lines: [], total: 1_000_000 };
    const log = Object.fromEntries(['info', 'warn', 'error'].map((level) => [level, (a, b) => c.lines.push(b ?? a?.message ?? a)]));
    c.file = path.join(dir, 'deletion.json');
    c.set = (r) => writeFileSync(c.file, JSON.stringify(r));
    if (rules) c.set(rules);
    c.used = () => filesIn(root).reduce((n, f) => { try { return n + statSync(path.join(root, f)).size; } catch { return n; } }, 0);
    writeFileSync(path.join(dir, 'locations.json'), JSON.stringify([{ id: FOLDER, name: 'Main', root, default: true }]));
    if (state) await db.locations.insertOne({ _id: FOLDER, name: 'Main', since: new Date(), deletion: state });
    c.go = async () => {
      if (state) { mkdirSync(path.join(dir, 'state'), { recursive: true }); mkdirSync(root, { recursive: true }); writeFileSync(path.join(dir, 'state', 'installation.json'), '{"id":"mine"}'); writeFileSync(path.join(root, '.nvr-location'), JSON.stringify({ installation: 'mine', location: FOLDER })); }
      c.mover = new Mover({
        config, log, timing: { listMs: 50, statusMs: 50 }, space: async () => ({ total: c.total, free: Math.max(0, c.total - c.used() - c.other) }),
        locationTiming: { idleMs: 30, verifyMs: 100, retryMs: [100], usageMs: 50, totalMs: 50, firstCheckMs: 3_600_000, deletion: { everyMs: 50, saveMs: 0, restMs: 200, leastBytes: 10_000_000, stallBytes: 1_000_000, clock: () => Date.now() - c.back, ...timing } },
      });
      cleanup(t, () => c.mover.stop());
      await c.mover.start();
      await waitFor('the folder', () => c.place()?.state === 'ok');
    };
    c.place = () => c.mover.status().locations[0];
    /** Recordings of a camera, `days` old, one after the other: files and entries. */
    c.put = async (slug, days, count, more = {}) => {
      const list = [];
      for (let i = 0; i < count; i += 1) {
        const startUtc = new Date(Math.floor((Date.now() - days * DAY) / MIN) * MIN - (i + 2) * MIN);
        const { folder, relPath } = nameFor({ slug, startUtc });
        mkdirSync(path.join(root, folder), { recursive: true });
        writeFileSync(path.join(root, relPath), Buffer.alloc(SIZE));
        list.push({ origin: `${slug}/${relPath}`, sourceId: `id-${slug}`, slug, state: 'stored', container: 'mpegts', startUtc, endUtc: new Date(startUtc.getTime() + MIN), durationMs: MIN, size: SIZE, locationId: FOLDER, folder, relPath, enteredAt: startUtc, ...more });
      }
      await db.sources.updateOne({ _id: `id-${slug}` }, { $set: { slug, name: slug, groups: [] } }, { upsert: true });
      await db.recordings.insertMany(list);
      return list.map((r) => r.relPath);
    };
    c.count = (state_) => db.recordings.countDocuments({ state: state_ });
    c.space = () => ({ total: c.total, free: c.total - c.used() - c.other });
    c.why = (why) => waitFor(`it to stop: ${why}\n${c.lines.join('\n')}`, () => c.place().deletion.why === why);
    c.calm = async (n, what) => { await wait(400); assert.equal(filesIn(root).length, n, what); };
    return c;
  }

  test('nothing is deleted while it is off, or when the rules came from a file that nobody saw', async (t) => {
    const c = await create(t);
    await c.go();
    await c.put('gate', 100, 5);
    await c.calm(5, 'no file with rules');
    c.set({ on: false, days: 1 });
    await c.calm(5, 'off');
    c.set(rulesOf({ days: 1 }));
    await c.why('changed');
    await c.calm(5, 'not agreed to');
    c.set({ ...agreed(rulesOf({ days: 90 })), days: 1 });
    await c.why('changed');
    writeFileSync(c.file, '{ "on": tru');
    await waitFor('the mistake', () => c.mover.status().problems.includes('deletion-invalid'));
    await c.calm(5, 'a mistake in the file');
  });

  test('by age, with another number for one camera: exactly what the preview says, and nothing else in the folder', async (t) => {
    const c = await create(t);
    await c.go();
    const old = await c.put('gate', 31, 130);                     // more than one step
    const kept = [...await c.put('gate', 29, 5), ...await c.put('yard', 31, 5), ...await c.put('yard', 59, 5)];
    old.push(...await c.put('yard', 61, 5), ...await c.put('roof', 40, 3, { sourceId: null }), ...await c.put('lobby', 40, 2, { state: 'quarantined' }));
    const strange = ['holiday.ts', 'gate/note.txt', `${path.posix.dirname(old[0])}/film.ts`, `${path.posix.dirname(old[0])}/gate_20200101T000000+0200.ts`];
    for (const f of strange) writeFileSync(path.join(c.root, f), 'x');
    const changed = await c.put('dock', 51, 1);
    writeFileSync(path.join(c.root, changed[0]), 'somebody else wrote this');
    const rules = agreed(rulesOf({ days: 30, cameras: { yard: 60 } }));
    const said = await amountOf(c.db, FOLDER, rules, Date.now());
    assert.equal(said.files, old.length + 1, 'also the one that turns out to be another file');
    c.set(rules);
    await waitFor('the old ones to go', async () => await c.count('deleted') === old.length);
    await wait(300);
    assert.deepEqual(filesIn(c.root), [...kept, ...strange, ...changed].sort());
    assert.equal(readFileSync(path.join(c.root, changed[0]), 'utf8'), 'somebody else wrote this');
    assert.deepEqual([(await c.db.recordings.findOne({ relPath: changed[0] })).keep, await c.count('deleting')], [true, 0]);
    assert.ok(!existsSync(path.join(c.root, path.dirname(old.at(-5)))) , 'an empty day is removed');
    assert.ok(existsSync(path.join(c.root, '.nvr-location')));
    const s = c.place().deletion;
    assert.deepEqual([s.on, s.why, s.waiting, s.today.files, s.today.bytes], [true, null, 0, old.length, old.length * SIZE]);
    // One that somebody took out of a recycle bin is found again.
    mkdirSync(path.dirname(path.join(c.root, old[0])), { recursive: true });
    c.set({ ...rules, on: false });
    writeFileSync(path.join(c.root, old[0]), Buffer.alloc(SIZE));
    c.mover.find(FOLDER);
    await waitFor('it to be listed', async () => await c.db.recordings.findOne({ relPath: old[0], state: { $in: ['stored', 'quarantined'] } }));
  });

  test('for space: the oldest first, of any camera, and only until there is enough', async (t) => {
    const c = await create(t);
    await c.go();
    await c.put('gate', 5, 20); await c.put('yard', 6, 20); await c.put('gate', 3, 20);
    assert.equal(c.space().free, 400_000);
    const rules = agreed(rulesOf({ days: 365 }));
    const said = await amountOf(c.db, FOLDER, rules, Date.now(), { space: c.space() });
    assert.equal(said.files, 11);
    c.set(rules);
    await waitFor('space', () => c.space().free >= 510_000);
    await c.calm(49, 'not one more than needed');
    assert.equal(await c.db.recordings.countDocuments({ state: 'deleted', slug: 'yard', 'deleting.why': 'space' }), 11, 'yard had the oldest');
    assert.equal(c.place().deletion.why, null);
    // A little less than the limit again: nothing happens before it is reached.
    c.other = 5_000;
    await c.calm(49, 'enough is still free');
    c.other = 15_000;
    await waitFor('more', () => filesIn(c.root).length === 47);
  });

  test('nothing younger than a day goes, even on a disk that is full', async (t) => {
    const c = await create(t);
    await c.go();
    await c.put('gate', 0, 30); await c.put('gate', 2, 3);
    c.other = 600_000;
    c.set(agreed(rulesOf({ days: 1 })));
    await c.why('too-small');
    await c.calm(30, 'the last day stays');
    c.other = 0;
    await c.why(null);
  });

  test('a clock that jumps, or days without Archivon: it asks first', async (t) => {
    const at = Date.now() - 20 * DAY;
    const c = await create(t, { state: { asOf: Date.now() - 5 * DAY, approvedAt: at }, rules: agreed(rulesOf({ days: 30 }), [FOLDER], at) });
    await c.put('gate', 32, 6); await c.put('gate', 10, 2);
    await c.go();
    await c.why('clock');
    await c.calm(8, 'nothing before somebody agrees');
    c.mover.confirmDeletion(FOLDER);
    await waitFor('it to go on', () => filesIn(c.root).length === 2);
    assert.equal(c.place().deletion.why, null);
    assert.ok(Date.now() - (await c.db.locations.findOne({ _id: FOLDER })).deletion.asOf < 10_000);
  });

  test('a clock that was wrong for a while: what was recorded with a wrong date is not taken for old', async (t) => {
    const c = await create(t);
    await c.go();
    c.set(agreed(rulesOf({ days: 30 })));
    const asOf = async () => (await c.db.locations.findOne({ _id: FOLDER })).deletion?.asOf ?? 0;
    await waitFor('the first look', async () => await asOf() > Date.now() - 5000);
    c.back = 9000 * DAY;                                          // an empty battery: the clock is back in the past
    await waitFor('it to see the wrong clock', async () => await asOf() < Date.now() - 8000 * DAY);
    await c.put('gate', 9000, 5);
    await c.calm(5, 'they are new for this clock');
    c.back = 0;
    await c.why('clock');
    await c.calm(5, 'made a moment ago, with an old date');
  });

  test('a folder that was not there when somebody agreed, and recordings that were brought back: it asks first', async (t) => {
    const c = await create(t, { rules: agreed(rulesOf({ days: 30 }), []) });
    await c.go();
    // Without anything over the limit there is nothing to ask.
    await waitFor('the first look', async () => (await c.db.locations.findOne({ _id: FOLDER }))?.deletion?.asOf);
    assert.equal(c.place().deletion.why, null);
    const list = await c.put('gate', 40, 4);
    await waitFor('them to go', () => filesIn(c.root).length === 0);
    for (const f of list) { mkdirSync(path.dirname(path.join(c.root, f)), { recursive: true }); writeFileSync(path.join(c.root, f), Buffer.alloc(SIZE)); }
    c.mover.find(FOLDER);
    await c.why('found');
    await c.calm(4, 'found recordings stay');
    assert.equal(c.place().found.added, 4);
    // Agreeing to the rules again, with a preview, counts as well.
    c.set(agreed(rulesOf({ days: 30 })));
    await waitFor('them to go', () => filesIn(c.root).length === 0);

    const d = await create(t, { rules: agreed(rulesOf({ days: 30 }), []) });
    mkdirSync(d.root);
    const [old] = await d.put('gate', 40, 1);
    await d.go();
    await waitFor('the reason', () => ['new-folder', 'found'].includes(d.place().deletion.why));
    assert.ok(existsSync(path.join(d.root, old)));
  });

  test('when something else fills the disk, or a recycle bin keeps everything, it stops', async (t) => {
    const c = await create(t, { timing: { leastBytes: 50_000 } });
    await c.go();
    await c.put('gate', 5, 40);
    c.set(agreed(rulesOf({ days: 365 })));
    await waitFor('the first look', async () => (await c.db.locations.findOne({ _id: FOLDER })).deletion?.window);
    c.other = 600_000;                                            // more than all recordings
    await c.why('too-much');
    await c.calm(35, 'five files were a normal day');
    c.mover.confirmDeletion(FOLDER);
    await waitFor('more', () => filesIn(c.root).length < 30);

    const d = await create(t, { timing: { stallBytes: 45_000 } });
    await d.go();
    await d.put('gate', 5, 60);
    const total = d.used();
    Object.defineProperty(d, 'other', { get: () => total - d.used() });   // what is deleted still takes its space
    d.set(agreed(rulesOf({ days: 365 })));
    await d.why('not-freed');
    const left = filesIn(d.root).length;
    assert.ok(left >= 40 && left < 60, String(left));
    await d.calm(left, 'it does not go on');
  });

  test('a wrong or missing mark: nothing is deleted, also not what was marked before', async (t) => {
    const c = await create(t);
    await c.go();
    await c.put('gate', 40, 5);
    const marker = path.join(c.root, '.nvr-location');
    const right = readFileSync(marker, 'utf8');
    writeFileSync(marker, JSON.stringify({ installation: 'other', location: FOLDER }));
    c.set(agreed(rulesOf({ days: 30 })));
    await c.db.recordings.updateMany({}, { $set: { state: 'deleting', was: 'stored', deleting: { why: 'hand' } } });
    c.mover.marked();
    await waitFor('the state', () => c.place().state === 'marker-wrong');
    await c.calm(5, 'another Archivon');
    renameSync(marker, `${marker}-x`);
    await waitFor('the state', () => c.place().state === 'marker-missing');
    await c.calm(6, 'an unknown disk');
    rmSync(`${marker}-x`); writeFileSync(marker, right);
    await waitFor('them to go', () => filesIn(c.root).length === 0);
    await waitFor('the entries', async () => await c.count('deleted') === 5);
  });

  test('after a stop in the middle it is finished, and a file that is held is tried again', async (t) => {
    const c = await create(t, { state: {} });
    const list = await c.put('gate', 3, 4, { state: 'deleting', was: 'stored', deleting: { why: 'hand', by: 'dana' } });
    rmSync(path.join(c.root, list[0]));                           // deleted, but the program ended before it was noted
    const held = path.join(c.root, list[1]);
    const other = spawn('powershell.exe', ['-NoProfile', '-Command', `$f = [IO.File]::Open($env:A_FILE, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $f.Close()`], { env: { ...process.env, A_FILE: held }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    cleanup(t, () => other.kill());
    await new Promise((resolve) => { other.stdout.once('data', resolve); });
    await c.go();
    await waitFor('the others', async () => await c.count('deleted') === 3);
    await waitFor('the reason', () => c.place().deletion.why === 'no-rights');
    assert.deepEqual([c.place().deletion.waiting, existsSync(held)], [1, true]);
    other.stdin.end('\n');
    await waitFor('the last one', async () => await c.count('deleted') === 4, 10_000);
    await waitFor('the reason to end', () => c.place().deletion.why === null);
  });

  test('turning it off counts at once, and each day gets a line in the audit log', async (t) => {
    const yesterday = { date: '2026-01-01', files: 7, bytes: 5e9, until: Date.now() - 31 * DAY };
    const c = await create(t, { state: { asOf: Date.now(), approvedAt: 1, day: yesterday } });
    await c.go();
    await c.put('gate', 40, 2000);
    c.set(agreed(rulesOf({ days: 30 })));
    await waitFor('some', async () => await c.count('deleted') > 100);
    c.set({ on: false });
    await waitFor('it to notice', () => c.place().deletion.on === false);
    await waitFor('the marked ones', async () => await c.count('deleting') === 0);
    const left = filesIn(c.root).length;
    assert.ok(left > 0, 'it was too fast for this test');
    await c.calm(left, 'off is off');
    const note = await c.db.audit.findOne({ action: 'recordings-cleaned' });
    assert.deepEqual([note.detail.folder, note.detail.day, note.detail.files, note.detail.gigabytes], ['Main', '2026-01-01', 7, 5]);
  });

  test('on the screens: first the numbers, then a yes to exactly these, and only for who may', async (t) => {
    const dir = tempDir(t);
    const root = path.join(dir, 'recordings');
    const uri = mongo.uri(`d${randomUUID().slice(0, 8)}`);
    const cams = [camera(5000, { slug: 'gate', name: 'Gate', groups: ['north'], enabled: false }), camera(5001, { slug: 'yard', name: 'Yard', groups: ['south'], enabled: false })];
    const oldRoot = path.join(dir, 'old');
    mkdirSync(oldRoot);
    const app = await startArchivon(t, dir, cams, { database: uri, locations: [{ id: FOLDER, name: 'Main', root, default: true }, { id: OLD, name: 'Old', root: oldRoot, readOnly: true }] });
    const db = new Database(uri);
    cleanup(t, () => db.close());
    const accounts = new Accounts(db, { cost: 4 });
    await accounts.addRole({ name: 'Cleaner', permissions: ['playback.view', 'storage.view', 'recordings.delete'], groups: ['north'] }, {});
    const cleaner = (await accounts.roles()).find((r) => r.name === 'Cleaner')._id;
    for (const [username, role] of [['sue', 'superuser'], ['cleo', cleaner]]) await accounts.addUser({ username, password: ADMIN.password, role });
    const as = async (username) => {
      const cookie = await signIn(app.url, { username, password: ADMIN.password });
      const ask = async (method, p, body) => { const r = await fetch(app.url + p, { method, headers: { cookie, 'content-type': 'application/json', 'x-archivon': '1' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, ...await r.json() }; };
      return { get: (p) => ask('GET', p), post: (p, body) => ask('POST', p, body) };
    };
    const [admin, sue, cleo] = [await as(ADMIN.username), await as('sue'), await as('cleo')];
    await waitFor('the folder', async () => (await admin.get('api/locations')).folders[0].status?.state === 'ok');

    const t0 = Math.floor((Date.now() - 40 * DAY) / 3_600_000) * 3_600_000;
    const list = [];
    for (const c of cams) for (let i = 0; i < 60; i += 1) {
      const startUtc = new Date(t0 + i * MIN + 20);                // each one ends a little after the full minute
      const { folder, relPath } = nameFor({ slug: c.slug, startUtc });
      mkdirSync(path.join(root, folder), { recursive: true }); writeFileSync(path.join(root, relPath), Buffer.alloc(SIZE));
      list.push({ origin: `${c.slug}/${i}`, sourceId: c.id, slug: c.slug, state: 'stored', container: 'mpegts', startUtc, endUtc: new Date(startUtc.getTime() + MIN), durationMs: MIN, size: SIZE, locationId: FOLDER, folder, relPath, enteredAt: startUtc, video: { codec: 'h264' } });
    }
    list.push({ origin: 'old/x', sourceId: cams[0].id, slug: 'gate', state: 'stored', container: 'mp4', startUtc: new Date(t0 + 5 * MIN), endUtc: new Date(t0 + 6 * MIN), durationMs: MIN, size: 5, locationId: OLD, folder: 'x', relPath: 'x/x.mp4', enteredAt: new Date(t0) });
    list.push({ origin: 'gate/new', sourceId: cams[0].id, slug: 'gate', state: 'indexed', work: true, startUtc: new Date(t0 + 7 * MIN), endUtc: new Date(t0 + 7.9 * MIN), durationMs: MIN, size: 5, enteredAt: new Date(t0) });
    await db.recordings.insertMany(list);

    // By hand: ten minutes of one camera.
    const range = { camera: cams[0].id, from: t0 + 5 * MIN, to: t0 + 15 * MIN };
    assert.equal((await sue.post('api/recordings/delete-preview', range)).status, 403, 'a superuser may not');
    assert.equal((await cleo.post('api/recordings/delete-preview', { ...range, camera: cams[1].id })).status, 404, 'a camera of another group');
    assert.equal((await admin.post('api/recordings/delete-preview', { ...range, to: range.from + 30 * 3_600_000 })).error, 'range-long');
    const p = await cleo.post('api/recordings/delete-preview', range);
    assert.deepEqual([p.files, p.bytes, p.from, p.to, p.moving, p.stay], [10, 10 * SIZE, t0 + 5 * MIN + 20, t0 + 15 * MIN + 20, 1, 1]);
    for (const wrong of [{ files: 9 }, { first: p.from + 1 }, { last: undefined }, { to: range.to + MIN }]) assert.equal((await cleo.post('api/recordings/delete', { ...range, files: 10, first: p.from, last: p.to, ...wrong })).error, 'numbers-changed', JSON.stringify(wrong));
    assert.equal(filesIn(root).length, 120);
    assert.equal((await cleo.post('api/recordings/delete', { ...range, files: 10, first: p.from, last: p.to })).files, 10);
    const kinds = async () => (await admin.get(`api/recordings?camera=${cams[0].id}&from=${t0}&to=${t0 + 60 * MIN}`)).segments.reduce((n, s) => ({ ...n, [s.kind]: (n[s.kind] ?? 0) + 1 }), {});
    assert.equal((await kinds()).deleted, 10, 'hidden at once');
    await waitFor('the files to go', () => filesIn(root).length === 110);
    assert.ok(!filesIn(root).some((f) => list.slice(5, 15).some((x) => x.relPath === f)));
    const seg = String((await db.recordings.findOne({ origin: 'gate/6' }))._id);
    assert.equal((await admin.get(`api/segment/${seg}.ts`).catch(() => ({ status: 404 }))).status, 404);

    // The rules.
    const now = await admin.get('api/deletion');
    assert.deepEqual([now.rules.on, now.mayChange, (await sue.get('api/deletion')).mayChange, (await cleo.get('api/deletion')).mayChange], [false, true, false, false]);
    assert.deepEqual((await cleo.get('api/deletion')).cameras.map((x) => x.name), ['Gate']);
    const rules = { on: true, days: 30, freePercent: 1, freeGb: 1, cameras: { yard: 50 } };
    for (const u of [sue, cleo]) assert.equal((await u.post('api/deletion/preview', { rules })).status, 403);
    assert.equal((await admin.post('api/deletion/preview', { rules: { ...rules, days: 0 } })).issues[0].field, 'days');
    const said = await admin.post('api/deletion/preview', { rules });
    assert.deepEqual([said.files, said.away, said.folders.map((f) => f.name)], [50, [], ['Main']]);
    assert.equal((await admin.post('api/deletion/save', { rules, version: now.version })).error, 'numbers-changed', 'nobody saw them');
    assert.equal((await admin.post('api/deletion/save', { rules, version: 'x', files: 50 })).error, 'changed-meanwhile');
    assert.equal(filesIn(root).length, 110);
    assert.equal((await admin.post('api/deletion/save', { rules, version: now.version, files: 50 })).files, 50);
    await waitFor('the rules to work', () => filesIn(root).length === 60);
    await wait(500);
    assert.ok(filesIn(root).every((f) => f.startsWith('yard/')));
    const status = await waitFor('the status', async () => { const s = (await sue.get('api/locations')).folders.find((f) => f.id === FOLDER).status.deletion; return s?.today?.files === 50 && s; });
    assert.deepEqual([status.on, status.why, status.today.files], [true, null, 50]);
    const log = (await admin.get('api/audit?')).entries.filter((e) => /delet/.test(e.action));
    assert.deepEqual(log.map((e) => [e.action, e.username]), [['deletion-changed', ADMIN.username], ['recordings-deleted', 'cleo']]);
    assert.equal(log[1].detail.files, 10);
  });
});
