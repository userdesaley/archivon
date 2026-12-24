import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { parseRules, RULES } from '../src/shared/alert-rules.js';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { PERMISSIONS } from '../src/shared/permissions.js';
import { Alerts } from '../src/web/alerts.js';
import { createApp } from '../src/web/app.js';
import { ADMIN, cleanup, settings, signIn, startDatabase, tempDir } from './helpers.js';

const T0 = Date.parse('2026-12-19T10:00:00Z');
const EVERYTHING = { username: 'boss', permissions: PERMISSIONS, groups: null };
const only = (...groups) => ({ username: `limited-${groups}`, permissions: PERMISSIONS, groups });

/** A system whose clock we turn ourselves, in steps of five seconds. */
async function create(t, { db = null, dir = tempDir(t), cameras = 2, now = T0 } = {}) {
  const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
  const c = { dir, now, errors: [], silent: new Set(), hour: null };
  c.cameras = Array.from({ length: cameras }, (_, i) => ({ id: `cam-${i}`, name: `Camera ${i}`, groups: [i % 2 ? 'south' : 'north'], state: 'healthy', cause: null }));
  c.recorder = []; c.mover = []; c.indexer = [];
  c.folder = { id: 'main', name: 'Main', state: 'ok', warnings: [] };
  c.waiting = { files: 0, oldestMs: null }; c.quarantine = 0;
  c.parts = ['recorder', 'indexer', 'mover', 'web'].map((name) => ({ name, state: 'running', restarts: 0 }));
  const reports = {};
  const log = { warn() {}, info() {}, error: (...a) => c.errors.push(a.at(-1)) };
  c.open = () => { c.alerts = new Alerts({ config, db, log, getState: () => ({ parts: c.parts, reports }), getHour: async () => c.hour }); return c.alerts.load(); };
  await c.open();
  /** Lets time pass. */
  c.pass = async (minutes) => {
    for (const end = c.now + minutes * 60_000; c.now < end;) {
      c.now += 5_000;
      if (!c.silent.has('cameras')) reports.cameras = { at: c.now, problems: c.recorder, cameras: structuredClone(c.cameras) };
      if (!c.silent.has('storage')) reports.storage = { at: c.now, problems: c.mover, locations: [structuredClone(c.folder)] };
      if (!c.silent.has('indexing')) reports.indexing = { at: c.now, problems: c.indexer, waiting: c.waiting, quarantine: c.quarantine };
      await c.alerts.tick(c.now);
    }
  };
  c.list = (user = EVERYTHING) => c.alerts.current(user);
  c.rules = () => c.list().map((a) => `${a.rule}${a.endedAt === null ? '' : ' ended'}`).sort();
  return c;
}

test('changed rules are checked', () => {
  assert.deepEqual(parseRules({ 'camera-offline': 5, 'folder-space': false }).rules, { 'camera-offline': 5, 'folder-space': false });
  for (const bad of [null, [], 5, { x: 1 }, { 'camera-offline': -1 }, { 'camera-offline': '5' }, { 'camera-offline': true }, { 'camera-missing': 60 }, { 'part-failing': 0 }, { constructor: 1 }]) assert.ok(parseRules(bad).issues, JSON.stringify(bad));
});

test('nothing starts in the first three minutes, and a healthy system has no alerts', async (t) => {
  const c = await create(t);
  c.cameras[0].state = 'offline';
  await c.pass(2.9);
  assert.deepEqual(c.rules(), []);
  await c.pass(0.2);
  assert.deepEqual(c.rules(), ['camera-offline']);
  const d = await create(t);
  await d.pass(200);
  assert.deepEqual(d.rules(), []);
  assert.deepEqual([...c.errors, ...d.errors], []);
});

test('each problem starts an alert at its time, and ends two minutes after it is gone', async (t) => {
  const kinds = [
    ['camera-offline', 2, (c, on) => { c.cameras[0].state = on ? 'offline' : 'healthy'; }],
    ['camera-refused', 1, (c, on) => { Object.assign(c.cameras[0], on ? { state: 'offline', cause: 'login' } : { state: 'healthy', cause: null }); }],
    ['camera-unstable', 10, (c, on) => { c.cameras[0].state = on ? 'unstable' : 'healthy'; }],
    ['recording-paused', 0, (c, on) => { c.recorder = on ? ['disk-full'] : []; for (const x of c.cameras) x.state = on ? 'paused' : 'healthy'; }],
    ['recorder-broken', 0, (c, on) => { c.recorder = on ? ['ffmpeg-missing'] : []; }],
    ['folder-unavailable', 5, (c, on) => { c.folder.state = on ? 'unreachable' : 'ok'; }],
    ['folder-space', 60, (c, on) => { c.folder.warnings = on ? ['soon-full'] : []; }],
    ['deletion-stopped', 0, (c, on) => { c.folder.deletion = { on: true, why: on ? 'too-much' : null }; }],
    ['files-waiting', 0, (c, on) => { c.waiting = on ? { files: 7, oldestMs: 61 * 60_000 } : { files: 0, oldestMs: null }; }],
    ['many-missing', 0, (c, on) => { c.folder.warnings = on ? ['too-many-missing'] : []; }],
    ['database', 2, (c, on) => { c.mover = on ? ['database'] : []; c.indexer = on ? ['database'] : []; }],
    ['list-mistake', 5, (c, on) => { c.recorder = on ? ['sources-invalid'] : []; }],
  ];
  await Promise.all(kinds.map(async ([rule, minutes, set]) => {
    const c = await create(t);
    await c.pass(5);
    set(c, true);
    if (minutes) { await c.pass(minutes - 0.1); assert.deepEqual(c.rules(), [], `${rule} is too early`); }
    await c.pass(0.3);
    assert.deepEqual(c.rules(), [rule]);
    await c.pass(30);
    assert.deepEqual([c.rules(), c.list()[0].times], [[rule], 1], 'it is told once');
    set(c, false);
    await c.pass(1.8);
    assert.deepEqual(c.rules(), [rule]);
    await c.pass(0.4);
    assert.deepEqual(c.rules(), [`${rule} ended`], 'it stays in the list until somebody checks it off');
    assert.equal(await c.alerts.check(EVERYTHING, [c.list()[0].id], true, c.now), 1);
    assert.deepEqual(c.rules(), []);
    assert.deepEqual(c.errors, []);
  }));
});

test('damaged files and a part that fails again and again are counted', async (t) => {
  const c = await create(t);
  c.quarantine = 40;                                             // old ones say nothing
  await c.pass(70);
  for (let i = 0; i < 4; i += 1) { c.quarantine += 1; await c.pass(5); }
  c.parts[1].restarts = 2;
  await c.pass(1);
  assert.deepEqual(c.rules(), []);
  c.quarantine += 1; c.parts[1].restarts = 3;
  await c.pass(1);
  assert.deepEqual(c.rules(), ['damaged-files', 'part-failing']);
  assert.equal(c.list().find((a) => a.rule === 'part-failing').detail, 'indexer');
  await c.pass(75);
  assert.deepEqual(c.rules(), ['damaged-files ended', 'part-failing ended']);
  c.parts[1].restarts = 0;                                       // all of Archivon was started again
  await c.pass(5);
  for (let i = 1; i <= 3; i += 1) { c.parts[1].restarts = i; await c.pass(6); }
  assert.deepEqual(c.rules(), ['damaged-files ended', 'part-failing ended'], 'three times in 18 minutes is not "again and again"');
});

test('a healthy camera with missing minutes is told, unless something else explains it', async (t) => {
  const c = await create(t, { cameras: 4 });
  const hour = (minutes) => { c.hour = { cameras: c.cameras.map((x, i) => ({ id: x.id, minutes: i === 0 ? minutes : 60, expected: 60 })) }; };
  hour(40);
  await c.pass(62);
  assert.deepEqual(c.rules(), [], 'not before the camera was watched for an hour');
  await c.pass(3);
  assert.deepEqual(c.rules(), ['camera-missing']);
  assert.deepEqual(c.list()[0].cameras.map((x) => [x.id, x.detail]), [['cam-0', '20']]);
  hour(57); await c.pass(5);
  assert.deepEqual(c.rules(), ['camera-missing ended']);
  // This outage has an alert of its own.
  c.cameras[1].state = 'offline'; await c.pass(15); c.cameras[1].state = 'healthy';
  c.hour.cameras[1].minutes = 45;
  // And this camera was switched off for a while.
  c.cameras[2].state = 'off'; await c.pass(20); c.cameras[2].state = 'healthy'; c.hour.cameras[2].minutes = 40;
  await c.pass(30);
  assert.deepEqual(c.rules(), ['camera-missing ended', 'camera-offline ended']);
});

test('cameras that fail together share one alert; one that comes and goes makes one, too', async (t) => {
  const c = await create(t, { cameras: 50 });
  await c.pass(5);
  for (const [i, x] of c.cameras.entries()) { x.state = 'offline'; if (i % 10 === 9) await c.pass(1 / 12); }
  await c.pass(3);
  assert.equal(c.list().length, 1);
  assert.equal(c.list()[0].cameras.length, 50);
  for (const x of c.cameras.slice(1)) x.state = 'healthy';
  await c.pass(3);
  assert.equal(c.list()[0].endedAt, null);
  assert.equal(c.list()[0].cameras.filter((x) => x.endedAt === null).length, 1);
  c.cameras[0].state = 'healthy';
  await c.pass(3);
  await c.alerts.check(EVERYTHING, [c.list()[0].id], true, c.now);
  // All night: five minutes away, ten minutes back.
  for (let i = 0; i < 12; i += 1) { c.cameras[0].state = 'offline'; await c.pass(5); if (i === 0) assert.equal(c.list()[0].checked, false, 'after it came back, it must be checked again'); c.cameras[0].state = 'healthy'; await c.pass(10); }
  assert.equal(c.list().length, 1);
  assert.equal(c.list()[0].times, 13);
  await c.pass(40);
  c.cameras[0].state = 'offline'; await c.pass(5);
  assert.equal(c.list().length, 2, 'much later it is a new one');
});

test('a silent part neither starts nor ends an alert', async (t) => {
  const c = await create(t);
  await c.pass(5);
  c.cameras[0].state = 'offline';
  await c.pass(5);
  c.silent.add('cameras'); c.cameras[0].state = 'healthy'; c.cameras[1].state = 'offline';
  await c.pass(30);
  assert.deepEqual(c.list().map((a) => a.cameras.map((x) => [x.id, x.endedAt])), [[['cam-0', null]]]);
  c.silent.clear();
  await c.pass(1.5);
  assert.equal(c.list()[0].endedAt, null, 'the two minutes count from the first new report');
  await c.pass(3);
  assert.deepEqual(c.rules(), ['camera-offline', 'camera-offline ended']);
});

test('a restart loses nothing and doubles nothing, also when the file is damaged', async (t) => {
  const c = await create(t);
  await c.pass(5);
  c.cameras[0].state = 'offline'; c.folder.state = 'unreachable';
  await c.pass(10);
  const was = c.list();
  assert.equal(was.length, 2);
  await c.open();
  assert.deepEqual(c.list(), was);
  await c.pass(10);
  assert.deepEqual(c.list(), was, 'still the same two');
  c.cameras[0].state = 'healthy';
  await c.open();                                                // it ended while nobody looked
  await c.pass(5);
  assert.deepEqual(c.rules(), ['camera-offline ended', 'folder-unavailable']);
  const before = readFileSync(path.join(c.dir, 'state', 'alerts.json'), 'utf8');
  await c.pass(5);
  assert.equal(readFileSync(path.join(c.dir, 'state', 'alerts.json'), 'utf8'), before, 'nothing is written while nothing changes');
  writeFileSync(path.join(c.dir, 'state', 'alerts.json'), '{"alerts":');
  await c.open();
  await c.pass(10);
  assert.deepEqual(c.rules(), ['folder-unavailable']);
  assert.equal(c.errors.length, 1);
});

test('rules can be changed and turned off while it runs, and a mistake changes nothing', async (t) => {
  const c = await create(t);
  const rules = (x) => writeFileSync(path.join(c.dir, 'alerts.json'), typeof x === 'string' ? x : JSON.stringify(x));
  await c.pass(5);
  rules({ 'camera-offline': 20, 'folder-unavailable': false });
  c.cameras[0].state = 'offline'; c.folder.state = 'unreachable';
  await c.pass(19);
  assert.deepEqual(c.rules(), []);
  await c.pass(2);
  assert.deepEqual(c.rules(), ['camera-offline']);
  for (const bad of ['{', '{"camera-offline":-5}', 'null']) { rules(bad); await c.pass(1); }
  assert.deepEqual([c.rules(), c.errors.length], [['camera-offline'], 3]);
  rules({ 'camera-offline': false, 'folder-unavailable': false });
  await c.pass(0.2);
  assert.deepEqual(c.rules(), ['camera-offline ended']);
  rmSync(path.join(c.dir, 'alerts.json'));
  await c.pass(1);
  assert.deepEqual(c.rules(), ['camera-offline', 'folder-unavailable']);
});

test('a pause keeps alerts away for one camera, a group or everything, and ends by itself', async (t) => {
  const c = await create(t, { cameras: 4 });
  await c.pass(5);
  await c.alerts.pause(EVERYTHING, { scope: 'camera', target: 'cam-0', name: 'Camera 0', groups: ['north'] }, 1, c.now);
  await c.alerts.pause(EVERYTHING, { scope: 'group', target: 'south', name: 'south' }, 4, c.now);
  for (const x of c.cameras) x.state = 'offline';
  await c.pass(50);
  assert.deepEqual(c.list().flatMap((a) => a.cameras.map((x) => x.id)), ['cam-2']);
  await c.pass(12);
  assert.deepEqual(c.list().flatMap((a) => a.cameras.map((x) => x.id)).sort(), ['cam-0', 'cam-2']);
  await c.pass(200);
  assert.equal(c.list().flatMap((a) => a.cameras).length, 4);
  await c.alerts.pause(EVERYTHING, { scope: 'all', target: null, name: null }, 24, c.now);
  c.folder.state = 'unreachable';
  await c.pass(60);
  assert.ok(!c.rules().includes('folder-unavailable'));
  for (const x of c.cameras) x.state = 'healthy';
  await c.pass(5);
  assert.ok(c.rules().every((r) => r.endsWith(' ended')), 'a pause does not keep alerts open');
});

test('somebody who sees only some cameras sees and checks off only those', async (t) => {
  const c = await create(t, { cameras: 6 });
  await c.pass(5);
  for (const x of c.cameras) x.state = 'offline';
  c.folder.state = 'unreachable';
  await c.pass(8);
  const [north, nobody] = [only('north'), only()];
  assert.deepEqual(c.list(nobody).map((a) => a.rule), ['folder-unavailable']);
  assert.equal(c.alerts.unchecked({ ...nobody, permissions: ['alerts.view'] }), 0, 'storage needs its own permission');
  const mine = c.list(north).find((a) => a.cameras);
  assert.deepEqual(mine.cameras.map((x) => x.id), ['cam-0', 'cam-2', 'cam-4']);
  await c.alerts.check(north, [mine.id], true, c.now);
  assert.equal(c.list(north).find((a) => a.cameras).checked, true);
  assert.equal(c.list().find((a) => a.cameras).checked, false);
  assert.equal(c.list(only('south')).find((a) => a.cameras).checked, false);
  assert.equal(await c.alerts.check(only('west'), [mine.id], true, c.now), 0);
  await c.alerts.check(EVERYTHING, [mine.id], true, c.now + 1000);
  assert.equal(c.list().find((a) => a.cameras).checkedBy, 'boss');
  await c.alerts.check(EVERYTHING, [mine.id], false, c.now);
  assert.equal(c.list(north).find((a) => a.cameras).checked, false, 'it can be taken back');
});

describe('alerts with a database', () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  let mongo;
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { mongo = await startDatabase(suite); });

  test('the database gets later what it missed, and keeps the earlier ones', async (t) => {
    const db = new Database(mongo.uri('alerts'));
    cleanup(t, () => db.close());
    await db.ready();
    let away = true;
    const real = { get alerts() { if (away) throw new Error('away'); return db.alerts; } };
    const c = await create(t, { db: real, cameras: 4 });
    await c.pass(5);
    c.cameras[0].state = 'offline'; c.mover = ['database'];
    await c.pass(5);
    assert.deepEqual(c.rules(), ['camera-offline', 'database']);
    c.cameras[0].state = 'healthy'; c.mover = [];
    await c.pass(5);
    await c.alerts.check(EVERYTHING, c.list().map((a) => a.id), true, c.now);
    await c.open();
    away = false;
    await c.pass(1);
    assert.equal(await db.alerts.countDocuments(), 2);
    await c.pass(60);
    c.cameras[1].state = 'offline';
    await c.pass(5);
    const all = await c.alerts.history(EVERYTHING, {});
    assert.deepEqual([all[0].rule, ...all.slice(1).map((a) => a.rule).sort()], ['camera-offline', 'camera-offline', 'database']);
    assert.ok(all[1].checked && all[1].checkedBy === 'boss');
    assert.deepEqual((await c.alerts.history(EVERYTHING, { camera: 'cam-1' })).length, 1);
    assert.deepEqual((await c.alerts.history(EVERYTHING, { rule: 'database' })).length, 1);
    assert.deepEqual((await c.alerts.history(only('north'), {})).map((a) => a.rule).sort(), ['camera-offline', 'database']);
    assert.deepEqual((await c.alerts.history(EVERYTHING, { before: all[0].id })).map((a) => a.id), all.slice(1).map((a) => a.id));
    assert.deepEqual((await c.alerts.history(EVERYTHING, { before: all[1].id })).map((a) => a.id), [all[2].id], 'also when two began at the same moment');
    // An old one is no longer in the file, and can be changed all the same.
    const old = all.find((a) => a.rule === 'database').id;
    assert.ok(!readFileSync(path.join(c.dir, 'state', 'alerts.json'), 'utf8').includes(old));
    assert.equal(await c.alerts.check(EVERYTHING, [old, 'nothing'], false, c.now), 1);
    assert.equal((await c.alerts.history(EVERYTHING, { rule: 'database' }))[0].checked, false);
    assert.ok(c.list().some((a) => a.id === old), 'it is in the list of unchecked ones again');
    await c.alerts.check(EVERYTHING, [old], true, c.now);
    const ended = await db.alerts.findOne({ rule: 'database' });
    assert.equal(Math.round((ended.expiresAt - ended.endedAt) / 86_400_000), 365);
    // Without the file, the database knows what is still open.
    rmSync(path.join(c.dir, 'state', 'alerts.json'));
    await c.open();
    assert.deepEqual(c.rules(), ['camera-offline']);
  });

  test('the addresses check who may do what', async (t) => {
    const dir = tempDir(t);
    const db = new Database(mongo.uri('routes'));
    cleanup(t, () => db.close());
    const accounts = new Accounts(db, { cost: 4 });
    const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
    const [a, b] = ['a1', 'b2'].map((x, i) => ({ id: `00000000-0000-4000-8000-0000000000${x}`, slug: x, name: `<b>${x}</b>`, protocol: 'udp-unicast', address: '127.0.0.1', port: 5000 + i, groups: [i ? 'south' : 'north'] }));
    writeFileSync(path.join(dir, 'sources.json'), JSON.stringify([a, b]));
    const reports = {};
    const app = createApp({ basePath: '/', accounts, db, config, getState: () => ({ parts: [], reports }), log: { error() {}, warn() {}, info() {} } });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    cleanup(t, () => { server.closeAllConnections(); server.close(); });
    const url = `http://127.0.0.1:${server.address().port}/`;
    const as = async (username, role) => {
      await accounts.addUser({ username, password: ADMIN.password, role });
      const cookie = await signIn(url, { username, password: ADMIN.password });
      return async (p, body) => { const r = await fetch(url + p, body ? { method: 'POST', headers: { cookie, 'x-archivon': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { cookie } }); return { status: r.status, ...await r.json() }; };
    };
    const admin = await as('admin', 'administrator');
    await accounts.addRole({ id: 'north', name: 'North', permissions: ['alerts.view', 'alerts.manage'], groups: ['north'] }, {});
    await accounts.addRole({ id: 'watch', name: 'Watch', permissions: ['alerts.view'], groups: null }, {});
    const [north, watch, plain] = [await as('north', 'north'), await as('watch', 'watch'), await as('plain', 'user')];
    for (let now = T0; now < T0 + 600_000; now += 5000) { reports.cameras = { at: now, problems: [], cameras: [a, b].map((x) => ({ ...x, state: 'offline', cause: null })) }; await app.alerts.tick(now); }

    assert.equal((await plain('api/alerts')).status, 403);
    assert.deepEqual([(await watch('api/alerts/count')).unchecked, (await north('api/alerts/count')).unchecked], [1, 1]);
    const [alert] = (await admin('api/alerts')).alerts;
    assert.equal(alert.cameras.length, 2);
    assert.deepEqual((await north('api/alerts')).alerts[0].cameras.map((x) => x.name), ['<b>a1</b>']);
    assert.equal((await watch('api/alerts/check', { ids: [alert.id], checked: true })).status, 403);
    for (const bad of [{}, { ids: 'x', checked: true }, { ids: [alert.id] }, { ids: [alert.id], checked: 'yes' }]) assert.equal((await admin('api/alerts/check', bad)).status, 400);
    assert.equal((await admin('api/alerts/check', { ids: [{ $ne: 1 }, 'nothing'], checked: true })).count, 0);
    assert.equal((await admin('api/alerts/check', { ids: [alert.id], checked: true })).count, 1);
    assert.equal((await admin('api/alerts/count')).unchecked, 0);
    assert.equal((await admin('api/alerts/earlier')).alerts[0].checkedBy, 'admin');

    assert.equal((await north('api/alerts/pause', { scope: 'all', hours: 1 })).status, 404);
    assert.equal((await north('api/alerts/pause', { scope: 'camera', target: b.id, hours: 1 })).status, 404);
    assert.equal((await north('api/alerts/pause', { scope: 'group', target: 'south', hours: 1 })).status, 404);
    assert.equal((await north('api/alerts/pause', { scope: 'camera', target: a.id, hours: 1 })).status, 200);
    for (const hours of [0, 2, 100, '1', undefined]) assert.equal((await admin('api/alerts/pause', { scope: 'all', hours })).status, 400);
    await admin('api/alerts/pause', { scope: 'group', target: 'south', hours: 24 });
    const { pauses } = await admin('api/alerts');
    assert.equal(pauses.length, 2);
    assert.equal((await north('api/alerts')).pauses.length, 1);
    assert.equal((await north('api/alerts/resume', { id: pauses.find((p) => p.target === 'south').id })).status, 404);
    for (const p of pauses) assert.equal((await admin('api/alerts/resume', { id: p.id })).status, 200);
    assert.equal((await admin('api/alerts')).pauses.length, 0);

    const { version, rules } = await watch('api/alerts/rules');
    assert.deepEqual(Object.keys(rules), Object.keys(RULES));
    assert.equal((await north('api/alerts/rules/save', { rules: { database: 5 }, version })).status, 403);
    assert.deepEqual((await admin('api/alerts/rules/save', { rules: { database: -5, x: 1 }, version })).issues.map((i) => i.field).sort(), ['database', 'x']);
    assert.equal((await admin('api/alerts/rules/save', { rules: { database: false }, version })).status, 200);
    assert.equal((await admin('api/alerts/rules/save', { rules: { database: 9 }, version })).error, 'changed-meanwhile');
    assert.equal((await watch('api/alerts/rules')).rules.database, false);
    assert.equal((await admin('api/alerts/rules/history')).changes.length, 1);
    const actions = (await admin('api/audit')).entries.map((e) => e.action);
    for (const x of ['alerts-paused', 'alerts-resumed', 'alerts-changed']) assert.ok(actions.includes(x), x);
  });
});
