import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import https from 'node:https';
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { buildRelease } from '../../scripts/build-release.mjs';
import { findMongod } from '../../scripts/mongod.mjs';
import { Accounts } from '../src/shared/accounts.js';
import { Database } from '../src/shared/database.js';
import { ownUri } from '../src/shared/own-database.js';
import { Setup, serviceXml } from '../src/tools/setup/setup-work.js';
import { MONGODB } from '../src/tools/setup/get-mongodb.js';
import { translate } from '../src/tools/setup/texts.js';
import { fromWindow, readAnswers } from '../src/tools/setup/window.js';
import { serviceSid, Windows } from '../src/tools/setup/windows.js';
import { TestWindows } from './pretend-windows.js';
import { ADMIN, cleanup, FFMPEG as SHIPPED, freePort, isAlive, signIn, tempDir, waitFor } from './helpers.js';

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const FFMPEG = path.dirname(SHIPPED);
const linkOrCopy = (from, to) => { try { linkSync(from, to); } catch { cpSync(from, to); } };

let built; let shelf;
before(async () => {
  shelf = path.resolve(import.meta.dirname, '..', '..', 'dist', `test-${process.pid}`);
  built = await buildRelease({ out: shelf, version: '1.0.0', zip: false, ui: false });
});
after(() => rmSync(shelf, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

/** The same package with another version, and with changed files: {path: (text) => text}. */
function other(version, changes = {}) {
  const from = path.join(built.folder, 'program');
  const to = path.join(shelf, version);
  const manifest = JSON.parse(readFileSync(path.join(from, 'manifest.json'), 'utf8'));
  manifest.version = version;
  const all = { 'server/package.json': (s) => s.replace('"version": "1.0.0"', `"version": "${version}"`), ...changes };
  for (const f of Object.keys(manifest.files)) {
    mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    if (!all[f]) { linkSync(path.join(from, f), path.join(to, f)); continue; }
    const [a, b] = [readFileSync(path.join(from, f), 'utf8')].flatMap((s) => [s, all[f](s)]);
    assert.notEqual(a, b, f);
    writeFileSync(path.join(to, f), b);
    manifest.files[f] = sha(path.join(to, f));
  }
  writeFileSync(path.join(to, 'manifest.json'), JSON.stringify(manifest));
  return to;
}

/** A package with two files, for everything that ends before the program starts. */
function small() {
  const to = path.join(shelf, 'small');
  if (existsSync(to)) return to;
  const files = Object.fromEntries(['server/package.json', 'service/winsw.exe'].map((f) => { mkdirSync(path.dirname(path.join(to, f)), { recursive: true }); cpSync(path.join(built.folder, 'program', f), path.join(to, f)); return [f, sha(path.join(to, f))]; }));
  writeFileSync(path.join(to, 'manifest.json'), JSON.stringify({ version: '1.0.0', files }));
  return to;
}

async function create(t) {
  const dir = tempDir(t);
  const c = { dir, windows: new TestWindows(), said: [] };
  c.answers = {
    name: 'archivon-x', title: 'Archivon X', program: path.join(dir, 'Program Files', 'Archivon'), data: path.join(dir, 'Data'), workDir: path.join(dir, 'Data', 'work'), backupDir: path.join(dir, 'backups'),
    localPort: await freePort(), databasePort: await freePort(), mongod: findMongod(), ffmpegDir: FFMPEG, network: { port: await freePort(), names: ['nvr.example.test', '127.0.0.1'], certificate: 'own' }, firewall: ['LocalSubnet'],
  };
  c.setup = (source = path.join(built.folder, 'program'), times = {}) => new Setup({ windows: c.windows, source, logCopies: dir, say: (s) => { c.said.push(s); if (process.env.SAY) console.log(new Date().toISOString().slice(14, 23), s); }, times: { startMs: 90_000, steadyMs: 3_000, lookMs: 200, ...times } });
  c.file = (...p) => path.join(c.answers.program, ...p);
  c.url = `http://127.0.0.1:${c.answers.localPort}/`;
  c.uri = () => ownUri({ dataDir: c.answers.data, database: { own: { port: c.answers.databasePort } } });
  c.running = () => JSON.parse(readFileSync(path.join(c.answers.data, 'state', 'running.json'), 'utf8'));
  c.version = async () => { const cookie = await signIn(c.url, ADMIN); return (await (await fetch(`${c.url}api/status`, { headers: { cookie } })).json()); };
  c.addAdmin = async () => { const db = new Database(c.uri()); try { await new Accounts(db, { cost: 4 }).addUser({ ...ADMIN, role: 'administrator' }); } finally { await db.close(); } };
  c.logs = () => readdirSync(path.join(c.answers.data, 'logs')).filter((f) => f.includes('supervisor')).map((f) => readFileSync(path.join(c.answers.data, 'logs', f), 'utf8')).join('');
  cleanup(t, () => c.windows.stopService(c.answers.name));
  return c;
}

test('the number of a service account is the one that Windows uses', () => {
  for (const name of ['TrustedInstaller', 'archivon', 'archivon-test']) {
    assert.ok(execFileSync('sc.exe', ['showsid', name], { encoding: 'utf8', windowsHide: true }).includes(serviceSid(name)), name);
  }
});

test('Windows is read correctly, and a protected folder is open for nobody else', async (t) => {
  const w = new Windows();
  assert.equal(await w.serviceState('archivon-does-not-exist'), null);
  assert.equal(await w.serviceState('Dnscache'), 'running');
  const s = await w.system();
  assert.ok(s.build > 14393 && s.x64 && s.net > 394254, JSON.stringify(s));
  assert.ok(await w.freeBytes(path.join(tempDir(t), 'not', 'there', 'yet')) > 0);
  const dir = path.join(tempDir(t), 'protected');
  mkdirSync(dir);
  cleanup(t, () => execFileSync('icacls.exe', [dir, '/reset', '/Q'], { windowsHide: true }));
  await w.protect(dir);
  // A service that every Windows has, because only an account that exists is accepted.
  await assert.rejects(w.protect(dir, 'archivon-does-not-exist'));
  await w.protect(dir, 'Dnscache');
  const list = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Acl -LiteralPath $env:A_DIR).Sddl'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, A_DIR: dir } }).trim();
  const rules = list.slice(list.indexOf('D:')).match(/\([^)]+\)/g).sort();
  assert.match(list, /D:P/, 'nothing comes from the folder above');
  assert.deepEqual(rules.map((r) => r.split(';').at(-1).slice(0, -1)).sort(), ['BA', serviceSid('Dnscache'), 'SY'].sort());
});

test('a port that somebody uses is found, also without listening on the network', async (t) => {
  const { createServer } = await import('node:net');
  const w = new Windows();
  for (const host of ['127.0.0.1', '::1']) {
    const port = await freePort();
    assert.equal(await w.isPortFree(port), true);
    const s = createServer().listen(port, host);
    await new Promise((resolve) => { s.once('listening', resolve); });
    cleanup(t, () => new Promise((resolve) => { s.close(resolve); }));
    assert.equal(await w.isPortFree(port), false, host);
  }
});

test('a firewall rule that is not there can be closed, as after switching the access off', async () => {
  await new Windows().closeFirewall('archivon-does-not-exist');
});

test('addresses for other and for virtual computers are suggested, the real network card first', () => {
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  const cards = { 'VMware Network Adapter VMnet1': [v4('192.0.2.1')], 'Ethernet 3': [v4('192.0.2.9'), { family: 'IPv6', address: 'fe80::1', internal: false }], 'vEthernet (WSL (Hyper-V firewall))': [v4('192.0.2.2')], 'vEthernet (Office)': [v4('192.0.2.3')], 'Wi-Fi': [v4('169.254.1.2')], Loopback: [v4('127.0.0.1', true)] }; // clean-ok: made-up
  assert.deepEqual(new Windows().addresses(cards), ['192.0.2.9', '192.0.2.1', '192.0.2.3']);
});

test('special signs in paths can not break the settings of the service', () => {
  const xml = serviceXml({ name: 'a', title: 'A & B <x>', program: 'C:\\R&D "x"', data: 'C:\\d', version: '1.0.0' });
  assert.match(xml, /A &amp; B &lt;x&gt;/);
  assert.doesNotMatch(xml.replace(/&(?:amp|lt|gt|quot);/g, ''), /&/);
});

describe('installer', { concurrency: 1 }, () => {
  test('it finds everything that is missing, and changes nothing', async (t) => {
    const c = await create(t);
    const look = async (over, w = {}) => { Object.assign(c.windows, { admin: true, facts: { build: 20348, x64: true, net: 528040 }, free: 1e12 }, w); return (await c.setup().look({ ...c.answers, ...over })).problems.join('\n'); };
    assert.equal(await look({}), '');
    for (const [over, facts, text] of [
      [{ name: 'Bad Name' }, {}, /small letters/], [{}, { admin: false }, /Administrator rights/], [{}, { facts: { build: 9600, x64: true, net: 528040 } }, /Server 2016/], [{}, { facts: { build: 20348, x64: true, net: 0 } }, /\.NET/],
      [{ ffmpegDir: c.dir }, {}, /FFmpeg can not be used/], [{ mongod: null }, {}, /MongoDB was not found/], [{ mongod: path.join(FFMPEG, 'ffmpeg.exe') }, {}, /MongoDB/], [{}, { free: 1e9 }, /5 GB are needed/],
      [{ localPort: c.answers.databasePort }, {}, /only once/], [{ workDir: '\\\\server\\share\\work' }, {}, /on this computer/], [{ network: { port: c.answers.network.port, names: [], certificate: 'own' } }, {}, /names/], // clean-ok: made-up
    ]) assert.match(await look(over, facts), text);
    const { createServer } = await import('node:net');
    const s = createServer().listen(c.answers.network.port, '0.0.0.0');
    await new Promise((resolve) => { s.once('listening', resolve); });
    assert.match(await look({}), new RegExp(`port ${c.answers.network.port} .* is used`));
    await new Promise((resolve) => { s.close(resolve); });
    for (const d of [c.answers.data, c.answers.program]) { mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, 'something.txt'), 'x'); assert.match(await look({}), /has something else in it/); rmSync(d, { recursive: true }); }
    c.windows.services.set(c.answers.name, {});
    assert.match(await look({}), /already a service/);
    c.windows.services.clear();
    assert.deepEqual([c.windows.done, existsSync(c.answers.program), existsSync(c.answers.data)], [[], false, false]);
  });

  test('install.ps1 starts the installer of its package and passes its answer on', async (t) => {
    const c = await create(t);
    const ps = (...args) => new Promise((resolve) => { let out = ''; const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(built.folder, 'install.ps1'), ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); for (const x of [p.stdout, p.stderr]) x.on('data', (d) => { out += d; }); p.on('close', (code) => resolve({ code, out })); });
    const help = await ps();
    assert.deepEqual([help.code, /install\.ps1 check/.test(help.out)], [0, true], help.out);
    // Without administrator rights, or with a program that is not installed, nothing can be changed.
    const none = await ps('update', '--program', path.join(c.dir, 'nothing here'));
    assert.deepEqual([none.code, /is not installed in/.test(none.out)], [1, true], none.out);
    const check = await ps('check', '--test');
    assert.match(check.out, /the package is complete[^]*FFmpeg[^]*MongoDB/);
  });

  test('a damaged package is refused', async (t) => {
    const c = await create(t);
    const bad = path.join(c.dir, 'bad');
    cpSync(small(), bad, { recursive: true });
    writeFileSync(path.join(bad, 'server', 'package.json'), '{}');
    await assert.rejects(c.setup(bad).install(c.answers), /damaged: server\/package\.json/);
    rmSync(path.join(bad, 'manifest.json'));
    await assert.rejects(c.setup(bad).install(c.answers), /not complete/);
    assert.ok(!existsSync(c.answers.program));
  });

  for (const step of ['protect', 'create', 'open', 'start']) {
    test(`when "${step}" fails, everything is taken back`, async (t) => {
      const c = await create(t);
      c.windows.fail = step;
      await assert.rejects(c.setup(small()).install(c.answers), /not installed: made to fail.*\nEverything is as it was before/);
      assert.deepEqual([c.windows.services.size, existsSync(c.answers.program), existsSync(c.answers.data), existsSync(c.answers.backupDir)], [0, false, false, false]);
      if (step === 'start') assert.ok(c.windows.done.some(([w]) => w === 'close'));
    });
  }

  // Seen on a new virtual machine: Windows corrected its clock by 22 hours while Archivon was being installed.
  for (const hours of [22, -22]) {
    test(`the clock of the computer jumps by ${hours} hours during the start`, async (t) => {
      const c = await create(t);
      const real = Date.now;
      cleanup(t, () => { Date.now = real; });
      const start = c.windows.startService;
      c.windows.startService = async function (name) { await start.call(this, name); setTimeout(() => { Date.now = () => real() + hours * 3_600_000; }, 100); };
      assert.ok((await c.setup().install(c.answers)).version);
      Date.now = real;
      await c.addAdmin();
      await c.version();
    });
  }

  test('installing, updating, going back, and removing', async (t) => {
    const c = await create(t);
    const { data, program, name } = c.answers;
    mkdirSync(c.answers.backupDir); writeFileSync(path.join(c.answers.backupDir, 'mine.txt'), 'x');   // in use by somebody
    const r = await c.setup().install(c.answers);
    assert.equal(r.address, `https://nvr.example.test:${c.answers.network.port}/`);
    assert.match(readFileSync(r.authority, 'utf8'), /BEGIN CERTIFICATE/);
    const order = c.windows.done.filter(([w, f]) => w === 'create' || (w === 'protect' && f === data));
    assert.deepEqual(order, [['protect', data, undefined], ['create', name], ['protect', data, name]], 'closed for others from the beginning');
    assert.deepEqual(c.windows.done.find(([, f]) => f === c.answers.backupDir), ['allow', c.answers.backupDir, name]);
    assert.deepEqual(c.windows.done.find(([w]) => w === 'open'), ['open', name, c.answers.network.port, ['LocalSubnet']]);
    await c.addAdmin();
    assert.ok((await c.version()).parts.every((p) => p.state === 'running'));
    await assert.rejects(c.setup().install(c.answers), /already/);
    await assert.rejects(c.setup().update(program, { backup: async () => {} }), /installed already/);

    // The service stops Archivon properly: every part by itself, and the database last.
    await c.windows.stopService(name);
    const log = c.logs();
    assert.doesNotMatch(log, /not stop in time|unexpectedly|ended, it is started again/);
    assert.ok(log.includes('the database has stopped'), log.slice(-1500));
    await c.windows.startService(name);
    await waitFor('it runs again', () => c.version().catch(() => null));

    // A good version.
    const backups = [];
    const u = await c.setup(other('1.0.1')).update(program, { backup: async (i) => { backups.push(i.version); } });
    assert.deepEqual([u.from, u.to, backups, c.running().version], ['1.0.0', '1.0.1', ['1.0.0'], '1.0.1']);
    t.diagnostic(`recording stopped for ${u.stoppedMs} ms`);
    await c.version();                                            // the users are still there

    // Without a backup nothing changes.
    await assert.rejects(c.setup(other('1.0.2')).update(program, { backup: async () => { throw new Error('disk full'); } }), /disk full/);
    assert.equal(c.running().version, '1.0.1');

    // One that doesn't start, and one that breaks after a moment.
    const dead = other('1.1.0', { 'server/src/supervisor/main.js': (s) => `throw new Error('broken');\n${s}` });
    await assert.rejects(c.setup(dead, { startMs: 15_000 }).update(program, { backup: async () => {} }), /1\.1\.0 failed, and version 1\.0\.1 runs again[^]*Error: broken/);
    await c.version();
    const weak = other('1.1.1', { 'server/src/indexer/main.js': (s) => `${s}\nsetTimeout(() => process.exit(1), 2500);\n` });
    await assert.rejects(c.setup(weak, { startMs: 20_000, steadyMs: 8_000 }).update(program, { backup: async () => {} }), /1\.1\.1 failed, and version 1\.0\.1 runs again[^]*The last errors were:[^]*indexer: worker stopped unexpectedly[^]*A copy of the logs/);
    assert.equal(c.running().version, '1.0.1');
    assert.ok(!existsSync(c.file('change.json')));

    // The power fails in the middle of an update: the next one first goes back.
    writeFileSync(c.file('change.json'), JSON.stringify({ from: '1.0.1', to: '1.1.0' }));
    writeFileSync(c.file('service', `${name}.xml`), serviceXml({ ...c.answers, version: '1.1.0' }));
    await c.setup(other('1.2.0')).update(program, { backup: async (i) => { assert.equal(i.version, '1.0.1'); assert.equal(c.running().version, '1.0.1'); } });
    assert.equal(c.running().version, '1.2.0');
    assert.deepEqual(readdirSync(c.file('versions')).sort(), ['1.0.0', '1.0.1', '1.2.0']);
    await c.version();

    // Removing keeps the data, and a new installation takes it up again.
    const pids = (await c.version()).parts.map((p) => p.pid);
    const removed = await c.setup().remove(program);
    assert.deepEqual(removed.stays.sort(), [data, c.answers.workDir, c.answers.backupDir].sort());
    assert.ok(!existsSync(program) && existsSync(path.join(data, 'app.json')) && pids.every((p) => !isAlive(p)));
    assert.equal(c.windows.services.size, 0);
    const again = await c.setup().earlierAnswers({ ...c.answers, localPort: 1, network: null, firewall: null });
    assert.deepEqual([again.localPort, again.network.port, again.workDir], [c.answers.localPort, c.answers.network.port, c.answers.workDir]);
    await c.setup().install({ ...again, firewall: null });
    await c.version();

    // Removing everything: the recordings, backups and files of others stay.
    writeFileSync(path.join(data, 'not from Archivon.txt'), 'x');
    const all = await c.setup().remove(program, { alsoData: true });
    assert.deepEqual(readdirSync(data).sort(), ['not from Archivon.txt']);
    assert.ok(all.stays.includes(data) && existsSync(path.join(c.answers.backupDir, 'mine.txt')));
  });

  test('the Setup window: one answer file installs everything, also the second time, and removes it', async (t) => {
    const c = await create(t);
    const { program, data } = c.answers;
    const recordings = path.join(c.dir, 'הקלטות שלי');
    const d = { name: c.answers.name, title: 'Archivon X', program, data, workDir: path.join(data, 'work'), backupDir: path.join(data, 'backups'), localPort: 1, databasePort: c.answers.databasePort, networkPort: 1 };
    const source = path.join(built.folder, 'program');
    const fetched = [];
    const fetchMongodb = async ({ folder, beside }) => { fetched.push(beside); mkdirSync(folder, { recursive: true }); linkOrCopy(findMongod(), path.join(folder, 'mongod.exe')); };
    const password = 'made-up "for" \\tests שלום'; // clean-ok: made-up
    const said = [];
    const ask = async (command, given) => {
      const [answers, result] = [path.join(c.dir, 'answers.json'), path.join(c.dir, 'result.txt')];
      writeFileSync(answers, JSON.stringify({ language: 'he', beside: 'C:\\Downloads', ...given }));
      const read = await readAnswers(answers);
      assert.ok(!existsSync(answers), 'the file with the password is gone at once');
      const setup = new Setup({ windows: c.windows, source, logCopies: c.dir, fetchMongodb, say: (x) => said.push(translate(x, 'he')), times: { startMs: 90_000, steadyMs: 1_000, lookMs: 200 } });
      await fromWindow({ command, given: read, d, setup, windows: c.windows, result, source });
      const [word, address, other, file, ...text] = readFileSync(result, 'utf8').replace(/^\uFEFF/, '').split('\n');
      process.exitCode = 0;
      return { word, address, other, file, text: text.join('\n') };
    };
    const given = { others: true, recordings, localPort: c.answers.localPort, networkPort: c.answers.network.port, names: ['nvr.example.test'], admin: { username: 'Dana', password } };

    const short = await ask('install', { ...given, admin: { username: 'Dana', password: 'short' } }); // clean-ok: made-up
    assert.deepEqual([short.word, /at least 10/.test(short.text), existsSync(program), existsSync(data), existsSync(recordings)], ['failed', true, false, false, false]);

    const r = await ask('install', given);
    assert.deepEqual([r.word, r.address, r.other, fetched], ['good', c.url, `https://nvr.example.test:${c.answers.network.port}/`, ['C:\\Downloads']], r.text);
    assert.ok(existsSync(r.file) && said.every((x) => /[א-ת]/.test(x)), said.join('\n'));
    const cookie = await signIn(c.url, { username: 'dana', password });
    const get = async (p) => (await fetch(c.url + p, { headers: { cookie } })).json();
    const { parts } = await get('api/status');
    assert.ok(parts.every((p) => p.state === 'running'));
    assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'locations.json'), 'utf8')).map((x) => [x.name, x.root, x.default]), [['הקלטות', recordings, true]]);
    await waitFor('the folder to be in use', () => readdirSync(recordings).includes('.nvr-location'));
    assert.match(await (await fetch(`${c.url}licences.txt`)).text(), /FFmpeg[^]*LGPL/);
    const config = JSON.parse(readFileSync(path.join(data, 'app.json'), 'utf8'));
    assert.deepEqual([config.recorder.ffmpegDir, config.database.own.mongod], [null, path.join(program, 'mongodb', MONGODB.version, 'mongod.exe')]);
    assert.deepEqual(c.windows.done.find(([, f]) => f === recordings), ['protect', recordings, c.answers.name]);
    for (const f of readdirSync(c.dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && /\.(?:log|json|xml|txt)$/.test(x.name) && !x.parentPath.includes('versions'))) assert.ok(!readFileSync(path.join(f.parentPath, f.name), 'utf8').includes('made-up'), f.name);

    const gone = await ask('remove', { alsoData: false });
    assert.equal(gone.word, 'good');
    assert.ok(gone.text.includes(recordings) && existsSync(recordings) && !existsSync(program));
    const again = await ask('install', { others: false });
    assert.deepEqual([again.word, fetched.length], ['good', 2], again.text);
    await signIn(c.url, { username: 'dana', password });
    const marker = path.join(recordings, '.nvr-location');
    assert.ok(existsSync(marker), 'with its settings, the folder stays its own');
    writeFileSync(path.join(recordings, 'a recording.ts'), 'x');
    // A recording that waits, an empty one, a backup, and files of somebody else.
    await c.windows.stopService(c.answers.name);
    const write = (...f) => { mkdirSync(path.dirname(path.join(data, ...f)), { recursive: true }); writeFileSync(path.join(data, ...f), f.at(-1) === 'empty.ts' ? '' : 'waits'); };
    write('work', 'gate', 'run', 'waits.ts'); write('work', 'gate', 'run', 'empty.ts'); write('work', 'other', 'notes.txt');
    write('backups', 'archivon-backup-20260101T010000', 'app.json');
    const cleared = await ask('remove', { alsoData: true });
    assert.equal(cleared.word, 'good', cleared.text);
    assert.deepEqual(readdirSync(data, { recursive: true }).sort(), ['work', path.join('work', 'other'), path.join('work', 'other', 'notes.txt')], 'only what is not from Archivon');
    const moved = readdirSync(recordings).find((n) => n.startsWith('not sorted '));
    assert.equal(readFileSync(path.join(recordings, moved, 'gate', 'run', 'waits.ts'), 'utf8'), 'waits');
    assert.deepEqual([existsSync(marker), existsSync(path.join(recordings, 'a recording.ts'))], [false, true]);

    // Before 1.1.2, backups and the working folder stayed. They must not be in the way of a new installation, and one that fails must not touch them.
    const kept = path.join(data, 'backups', 'kept.txt');
    write('backups', 'kept.txt');
    assert.deepEqual(readdirSync(data).sort(), ['backups', 'work']);
    const make = c.windows.createService;
    c.windows.createService = async () => { throw new Error('made-up trouble'); };
    const failed = await ask('install', given);
    assert.deepEqual([failed.word, readdirSync(data).sort(), existsSync(kept)], ['failed', ['backups', 'work'], true], failed.text);
    c.windows.createService = make;
    const fresh = await ask('install', given);
    assert.equal(fresh.word, 'good', fresh.text);
    assert.ok(existsSync(kept));
    await signIn(c.url, { username: 'dana', password });
    rmSync(path.join(data, 'work', 'other'), { recursive: true }); rmSync(kept);
    assert.equal((await ask('remove', { alsoData: true })).word, 'good');
    assert.deepEqual([existsSync(data), existsSync(program), existsSync(path.join(recordings, 'a recording.ts'))], [false, false, true], 'nothing but recordings is left');
  });

  test('other computers are let in and kept out afterwards, and a mistake changes nothing', async (t) => {
    const c = await create(t);
    const { data, program, name } = c.answers;
    const [port, next] = [c.answers.network.port, await freePort()];
    await c.setup().install({ ...c.answers, network: null, firewall: null });
    const s = c.setup();
    const file = path.join(data, 'app.json');
    const firewall = () => c.windows.done.splice(0).filter(([w]) => ['open', 'close'].includes(w));
    const health = (p, host) => new Promise((resolve) => { https.get({ host: '127.0.0.1', port: p, path: '/health', servername: host, headers: { host }, ca: readFileSync(path.join(data, 'certificate', 'authority.crt')), agent: false }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', (e) => resolve(e.code)); });
    assert.deepEqual([(await s.networkState(program)).others, firewall()], [false, []]);

    const on = await s.setNetwork(program, { others: true, names: ['nvr.example.test', '127.0.0.1'], port });
    assert.deepEqual([on.others, on.address, on.newCertificate, existsSync(on.authority)], [true, `https://nvr.example.test:${port}/`, true, true]);
    assert.deepEqual(firewall(), [['close', name], ['open', name, port, ['LocalSubnet']]]);
    assert.equal(await health(port, 'nvr.example.test'), 200);

    const same = await s.setNetwork(program, { others: true, names: ['127.0.0.1', 'nvr.example.test'], port });
    assert.deepEqual([same.newCertificate, firewall()], [false, []], 'the other computers need nothing');

    const before = readFileSync(file, 'utf8');
    const { createServer } = await import('node:net');
    const busy = createServer().listen(next, '127.0.0.1');
    await new Promise((resolve) => { busy.once('listening', resolve); });
    for (const [bad, text] of [[{ port: next }, /used by another program/], [{ names: [] }, /names/], [{ names: ['a b!'] }, /names/], [{ port: c.answers.localPort }, /only once/], [{ port: 70000 }, /port/]]) await assert.rejects(s.setNetwork(program, { others: true, names: ['nvr.example.test'], port, ...bad }), text);
    await new Promise((resolve) => { busy.close(resolve); });
    c.windows.fail = 'open';
    await assert.rejects(s.setNetwork(program, { others: true, names: ['nvr.example.test'], port: next }), /Nothing was changed: made to fail/);
    c.windows.fail = null;
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.equal(await health(port, 'nvr.example.test'), 200);
    firewall();

    const off = await s.setNetwork(program, { others: false });
    assert.deepEqual([off.others, off.authority, firewall()], [false, null, [['close', name]]]);
    assert.equal(await health(port, 'nvr.example.test'), 'ECONNREFUSED');
  });

  test('an update also works when Archivon was stopped', async (t) => {
    const c = await create(t);
    const { name, program } = c.answers;
    await c.setup().install(c.answers);
    await c.windows.stopService(name);
    let ran = null;
    await c.setup(other('1.0.9')).update(program, { backup: async () => { ran = await c.windows.serviceState(name); } });
    assert.deepEqual([ran, c.running().version], ['running', '1.0.9']);
  });

  test('an installation that was broken off can be removed, and the tools of the package work', async (t) => {
    const c = await create(t);
    const s = c.setup();
    await s.install(c.answers);
    const record = JSON.parse(readFileSync(c.file('installed.json'), 'utf8'));
    writeFileSync(c.file('installed.json'), JSON.stringify({ ...record, unfinished: true }));
    const app = c.file('versions', '1.0.0');
    const tool = (...args) => execFileSync(path.join(app, 'node', 'node.exe'), args, { encoding: 'utf8', windowsHide: true, env: { ...process.env, ARCHIVON_CONFIG: path.join(c.answers.data, 'app.json') } });
    assert.match(tool(path.join(app, 'server', 'src', 'tools', 'backup.js')), /Backup made/);
    assert.match(tool(path.join(app, 'server', 'src', 'tools', 'users.js'), 'list'), /Roles/);
    assert.match(tool(path.join(app, 'server', 'src', 'tools', 'setup', 'setup.js')), /install\.ps1 check/);
    await assert.rejects(c.setup(other('1.0.3')).update(c.answers.program, { backup: async () => {} }), /broken off/);
    await assert.rejects(c.setup().install(c.answers), /broken off/);
    await c.setup().remove(c.answers.program);
    assert.ok(!existsSync(c.answers.program));
  });
});
