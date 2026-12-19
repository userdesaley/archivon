import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { MongoClient, ObjectId } from 'mongodb';
import { findMongod } from '../../scripts/mongod.mjs';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { OwnDatabase, ownUri } from '../src/shared/own-database.js';
import { Secrets } from '../src/shared/secrets.js';
import { isDue } from '../src/supervisor/backup-clock.js';
import { checkBackup, makeBackup, restoreBackup } from '../src/tools/backup-work.js';
import { ADMIN, cleanup, freePort, isAlive, runArchivon, settings, signIn, tempDir, waitFor } from './helpers.js';

const TOOL = path.join(import.meta.dirname, '..', 'src', 'tools', 'backup.js');
const log = () => { const lines = []; const write = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); return { lines, info: write, warn: write, error: write }; };

async function create(t, over = {}) {
  const dir = tempDir(t);
  const port = await freePort();
  const raw = { ...settings({ web: { port: await freePort() } }), database: { own: { mongod: findMongod(), port } }, backup: { dir: path.join(dir, 'backups'), keep: 3 }, ...over };
  const file = path.join(dir, 'app.json');
  writeFileSync(file, JSON.stringify(raw));
  const c = { dir, port, raw, file, config: parseConfig(JSON.stringify(raw), file), log: log() };
  c.database = async () => {
    const own = new OwnDatabase({ config: c.config, log: c.log, timing: { restartMs: [200] } });
    cleanup(t, () => own.stop());
    c.config.database.uri = own.uri;
    await own.start();
    return own;
  };
  c.run = (...args) => new Promise((resolve) => { let out = ''; const p = spawn(process.execPath, [TOOL, '--config', file, ...args], { windowsHide: true }); for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; }); p.on('close', (code) => resolve({ code, out })); });
  c.backups = () => readdirSync(c.config.backup.dir).sort();
  return c;
}

test('a backup is due once a day, after its hour, and again an hour after it failed', () => {
  const at = (x) => Date.parse(x);
  const now = at('2026-12-19T02:00:00Z');                         // 04:00 in Israel
  assert.equal(isDue({}, 3, now), true);
  assert.equal(isDue({}, 5, now), false);
  assert.equal(isDue({ lastAt: at('2026-12-19T01:00:00Z') }, 3, now), false);
  assert.equal(isDue({ lastAt: at('2026-12-18T21:00:00Z') }, 3, now), true);
  assert.equal(isDue({ lastAt: at('2026-12-18T22:30:00Z') }, 3, now), false, 'half past midnight in Israel is the same day');
  assert.equal(isDue({ lastAt: at('2026-12-18T01:00:00Z'), problemAt: now - 600_000 }, 3, now), false);
  assert.equal(isDue({ lastAt: at('2026-12-18T01:00:00Z'), problemAt: now - 3_700_000 }, 3, now), true);
});

describe('own database and backup', { concurrency: 3 }, () => {
  test('the own database wants its password, survives a crash, and closes properly', async (t) => {
    const c = await create(t);
    const own = await c.database();
    const key = readFileSync(path.join(c.dir, 'state', 'database.key'), 'utf8').trim();
    assert.ok(key.length >= 40);
    const list = async (uri) => { const m = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 }); try { return await m.db('archivon').collection('x').insertOne({ a: 1 }); } finally { await m.close(); } };
    await list(own.uri);
    for (const uri of [`mongodb://127.0.0.1:${c.port}/archivon`, own.uri.replace(key, 'x'.repeat(43))]) await assert.rejects(list(uri), /auth/i);
    await assert.rejects(list(own.uri.replace('archivon:', 'archivon-setup:')), /auth/i, 'the first administrator is gone');
    const mine = new MongoClient(own.uri);
    cleanup(t, () => mine.close());
    for (const command of [{ createUser: 'z', pwd: 'z', roles: [] }, { find: 'system.users' }, { dropDatabase: 1 }]) await assert.rejects(mine.db('admin').command(command), /not authorized/, JSON.stringify(command)); // clean-ok: made-up
    // Nobody else can add a user from this computer any more.
    const m = new MongoClient(`mongodb://127.0.0.1:${c.port}/`);
    await assert.rejects(m.db('admin').command({ createUser: 'other', pwd: 'x', roles: [] }), /auth/i); // clean-ok: made-up
    await m.close();

    const { pid } = own;
    process.kill(pid, 'SIGKILL');
    await waitFor('a new one', () => own.pid && own.pid !== pid);
    await waitFor('it to answer', () => list(own.uri).catch(() => null));
    await own.stop();
    assert.equal(own.pid, null);
    assert.match(readFileSync(path.join(c.dir, 'logs', 'mongod.log'), 'utf8'), /"shutdownCode":0|mongod shutdown complete|Shutting down.*"exitCode":0/s);
    assert.ok(!c.log.lines.join().includes(key) && !readFileSync(path.join(c.dir, 'logs', 'mongod.log'), 'utf8').includes(key));
  });

  test('a database that was forgotten by a crashed supervisor is closed first; a foreign one is left alone', async (t) => {
    const c = await create(t);
    const first = await c.database();
    const second = new OwnDatabase({ config: c.config, log: c.log });
    cleanup(t, () => second.stop());
    const { pid } = first;
    // The first one would start it again, as a supervisor does that still lives. So it is told to stop at the same time.
    await Promise.all([first.stop(), second.start()]);
    assert.ok(!isAlive(pid) && second.pid !== pid);
    assert.ok(ownUri(c.config) === second.uri);
  });

  test('Archivon runs with its own database, and stops it as the last part', async (t) => {
    const c = await create(t);
    const app = runArchivon(t, c.file);
    await waitFor(`the database\n${app.err}`, async () => { const uri = ownUri(c.config); if (!uri) return false; const d = new Database(uri); try { await new Accounts(d, { cost: 4 }).addUser({ ...ADMIN, role: 'administrator' }); return true; } catch { return false; } finally { await d.close(); } });
    const url = `http://127.0.0.1:${c.raw.web.port}/`;
    const cookie = await waitFor('signing in', () => signIn(url, ADMIN).catch(() => null));
    const status = await waitFor('all parts', async () => { const s = await (await fetch(`${url}api/status`, { headers: { cookie } })).json(); return s.parts.every((p) => p.state === 'running') && s; });
    assert.equal(status.parts.length, 4);
    const { press } = await import('./helpers.js');
    await press('break', app.child.pid);
    assert.equal(await app.ended, 0);
    await assert.rejects(fetch(`http://127.0.0.1:${c.port}/`));
    const lines = readdirSync(path.join(c.dir, 'logs')).filter((f) => f.includes('supervisor')).map((f) => readFileSync(path.join(c.dir, 'logs', f), 'utf8')).join('');
    assert.ok(lines.indexOf('the database has stopped') > lines.lastIndexOf('worker stopped'));
    assert.doesNotMatch(lines, /not stop in time/);
    const key = readFileSync(path.join(c.dir, 'state', 'database.key'), 'utf8').trim();
    for (const f of readdirSync(path.join(c.dir, 'logs'))) assert.ok(!readFileSync(path.join(c.dir, 'logs', f), 'utf8').includes(key), f);
  });

  test('a backup brings everything back, also on another computer', async (t) => {
    const c = await create(t);
    await c.database();
    const db = new Database(c.config.database.uri);
    cleanup(t, () => db.close());
    await db.ready();
    const accounts = new Accounts(db, { cost: 4 });
    await accounts.addUser({ ...ADMIN, role: 'administrator' });
    const recordings = Array.from({ length: 2500 }, (_, i) => ({ _id: new ObjectId(), origin: `a/${i}`, sourceId: 'a', startUtc: new Date(i * 60_000), endUtc: new Date((i + 1) * 60_000), size: 2 ** 33 + i, name: 'שער', video: { fps: 25.5 }, state: 'stored', wanted: null }));
    await db.recordings.insertMany(recordings);
    await db.sessions.insertOne({ _id: 'x' });
    const id = '00000000-0000-4000-8000-000000000001';
    for (const [f, v] of Object.entries({ 'sources.json': '[1]', 'locations.json': '[2]', 'settings.json': '{}', 'branding/brand.json': '{"name":{}}', 'certificate/server.key': 'K', 'state/installation.json': '{"id":"mine"}' })) { mkdirSync(path.dirname(path.join(c.dir, f)), { recursive: true }); writeFileSync(path.join(c.dir, f), v); }
    const secrets = new Secrets(c.dir);
    await secrets.change({ [id]: { origin: 'rtsp://x', password: 'p1' } }); // clean-ok: made-up
    const all = async (d) => { const m = new MongoClient(d); try { return Object.fromEntries(await Promise.all(['recordings', 'users', 'roles', 'audit'].map(async (n) => [n, await m.db().collection(n).find().sort({ _id: 1 }).toArray()]))); } finally { await m.close(); } };
    const was = await all(c.config.database.uri);

    const { folder, recordings: n } = await makeBackup(c.config);
    assert.equal(n, 2500);
    const { collections } = await checkBackup(folder);
    assert.ok(!collections.sessions && !collections.throttle);

    // Afterwards somebody changes and destroys things.
    await db.recordings.deleteMany({ startUtc: { $lt: new Date(6e7) } });
    await accounts.addUser({ username: 'later', password: ADMIN.password, role: 'user' });
    writeFileSync(path.join(c.dir, 'sources.json'), '[9]'); rmSync(path.join(c.dir, 'secrets.json'));
    const r = await restoreBackup(c.config, folder);
    assert.deepEqual(await all(c.config.database.uri), was);
    assert.equal(readFileSync(path.join(c.dir, 'sources.json'), 'utf8'), '[1]');
    assert.equal(readFileSync(path.join(r.aside, 'sources.json'), 'utf8'), '[9]');
    const again = new Secrets(c.dir); await again.load();
    assert.equal(again.get(id).password, 'p1');
    assert.equal(await db.sessions.countDocuments(), 0);
    const fresh = new Database(c.config.database.uri);
    cleanup(t, () => fresh.close());
    await fresh.ready();

    const other = await create(t);
    await other.database();
    await restoreBackup(other.config, folder);
    assert.deepEqual(await all(other.config.database.uri), was);
    assert.equal(readFileSync(path.join(other.dir, 'certificate', 'server.key'), 'utf8'), 'K');
  });

  test('a damaged backup changes nothing, and old ones go only when they are ours', async (t) => {
    const c = await create(t);
    await c.database();
    const db = new Database(c.config.database.uri);
    cleanup(t, () => db.close());
    await db.ready();
    await db.recordings.insertMany(Array.from({ length: 50 }, (_, i) => ({ origin: String(i) })));
    mkdirSync(path.join(c.dir, 'state'), { recursive: true });
    writeFileSync(path.join(c.dir, 'state', 'installation.json'), '{"id":"mine"}'); writeFileSync(path.join(c.dir, 'sources.json'), '[]');
    const day = (i) => new Date(Date.parse('2026-12-01T03:00:00Z') + i * 86_400_000);
    const { folder } = await makeBackup(c.config, { now: day(0) });
    const base = c.config.backup.dir;
    for (const n of ['archivon-backup-20200101T000000', 'my holiday pictures', 'archivon-backup-20200102T000000.part', 'archivon-backup-20261201T020000.part']) mkdirSync(path.join(base, n));
    utimesSync(path.join(base, 'archivon-backup-20200102T000000.part'), day(-5), day(-5));
    cpSync(folder, path.join(base, 'archivon-backup-20200103T000000'), { recursive: true });
    const manifest = path.join(base, 'archivon-backup-20200103T000000', 'manifest.json');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"mine"', '"somebody else"'));
    for (let i = 1; i <= 4; i += 1) await makeBackup(c.config, { now: day(i) });
    const left = c.backups();
    for (const n of ['archivon-backup-20200101T000000', 'archivon-backup-20200103T000000', 'my holiday pictures']) assert.ok(left.includes(n), n);
    assert.ok(!left.includes('archivon-backup-20200102T000000.part'));
    assert.deepEqual(left.filter((n) => /202612\d\dT030000$/.test(n)), ['03', '04', '05'].map((d) => `archivon-backup-202612${d}T030000`));

    const newest = path.join(base, 'archivon-backup-20261205T030000');
    const data = path.join(newest, 'database', 'recordings.bson.gz');
    const good = readFileSync(data);
    const before = await db.recordings.find().toArray();
    for (const bad of [good.subarray(0, good.length - 20), Buffer.from(good).fill(0, 50, 60)]) {
      writeFileSync(data, bad);
      await assert.rejects(restoreBackup(c.config, newest), /damaged/);
    }
    writeFileSync(data, good); rmSync(path.join(newest, 'manifest.json'));
    await assert.rejects(restoreBackup(c.config, newest), /not a complete backup/);
    assert.deepEqual(await db.recordings.find().toArray(), before);
    assert.ok(!readdirSync(c.dir).some((f) => f.startsWith('before-restore')));
  });

  test('the command makes, checks and restores, and refuses while Archivon runs', async (t) => {
    const c = await create(t);
    const own = await c.database();
    writeFileSync(path.join(c.dir, 'sources.json'), '[]');
    const made = await c.run();
    assert.equal(made.code, 0, made.out);
    const state = JSON.parse(readFileSync(path.join(c.dir, 'state', 'backup.json'), 'utf8'));
    assert.ok(Date.now() - state.lastAt < 60_000 && state.problem === null && existsSync(state.folder));
    assert.match((await c.run('--check', state.folder)).out, /is whole/);
    await own.stop();
    const failed = await c.run();
    assert.equal(failed.code, 1);
    const after = JSON.parse(readFileSync(path.join(c.dir, 'state', 'backup.json'), 'utf8'));
    assert.ok(after.problem && after.lastAt === state.lastAt);
    assert.ok(!failed.out.includes(readFileSync(path.join(c.dir, 'state', 'database.key'), 'utf8').trim()));
    const restored = await c.run('--restore', state.folder, '--yes');
    assert.deepEqual([restored.code, /Done\./.test(restored.out)], [0, true], restored.out);
    const { lockDataDir } = await import('../src/supervisor/lock.js');
    assert.equal(await lockDataDir(c.config.dataDir), true);
    assert.match((await c.run('--restore', state.folder, '--yes')).out, /Stop it first/);
  });
});
