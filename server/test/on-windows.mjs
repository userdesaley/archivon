// Tries the installer on a real Windows: service, rights, crash, update, way back, and removal.
// It needs administrator rights, so a person starts it: node test/on-windows.mjs [restart | after-restart | clean]
// Everything has names, folders and ports of its own ("archivon-test") and is removed at the end.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { buildRelease } from '../../scripts/build-release.mjs';
import { findMongod } from '../../scripts/mongod.mjs';
import { findFfmpeg } from '../src/recorder/ffmpeg.js';
import { Accounts } from '../src/shared/accounts.js';
import { Database } from '../src/shared/database.js';
import { ownUri } from '../src/shared/own-database.js';
import { Setup } from '../src/tools/setup/setup-work.js';
import { serviceSid, Windows } from '../src/tools/setup/windows.js';
import { TestWindows } from './pretend-windows.js';
import { ADMIN, camera, freeUdpPort, makeVideo, send, signIn, tempDir, waitFor } from './helpers.js';

const mode = process.argv[2] ?? 'all';
if (!['all', 'restart', 'after-restart', 'clean'].includes(mode)) { console.error('Use: node test/on-windows.mjs [restart | after-restart | clean]'); process.exit(2); }
const run = promisify(execFile);
const NAME = 'archivon-test';
// REHEARSAL=1 tries this script itself: without a service, without rights, and in a temporary folder.
const rehearsal = process.env.REHEARSAL ? mkdtempSync(path.join(tmpdir(), 'archivon-test-')) : null;
const programs = rehearsal ?? process.env.ProgramFiles;
const data = path.join(rehearsal ?? process.env.ProgramData, 'Archivon-test data');
const recordings = path.join(rehearsal ?? process.env.ProgramData, 'Archivon-test recordings');
const program = path.join(programs, 'Archivon-test');
const root = path.resolve(import.meta.dirname, '..', '..');
const shelf = path.join(root, 'dist', 'on-windows');
const report = path.join(root, 'dist', `on-windows-${mode}.txt`);
const url = 'http://127.0.0.1:8580/';
const windows = rehearsal ? Object.assign(new TestWindows(), { restartMs: 2_000 }) : new Windows();
const undo = [];
const t = { after: (fn) => undo.push(fn) };
const lines = [];
let failed = 0;

function say(text) { lines.push(text); console.log(text); mkdirSync(path.dirname(report), { recursive: true }); writeFileSync(report, `${lines.join('\n')}\n`); }
async function check(what, job) {
  const begin = Date.now();
  try { const more = await job(); say(`  good    ${what}${more ? `: ${more}` : ''} (${((Date.now() - begin) / 1000).toFixed(0)} s)`); return true; } catch (e) { failed += 1; say(`  FAILED  ${what}: ${e.message}`); return false; }
}

/** Everything on this computer that an installation could leave behind. Only reads. */
async function snapshot() {
  const script = `$ErrorActionPreference = 'Stop'
    Get-Service | ForEach-Object { "service: $($_.Name)" }
    Get-NetFirewallRule | ForEach-Object { "firewall: $($_.Name) $($_.Enabled) $($_.Action)" }
    Get-LocalUser | ForEach-Object { "user: $($_.Name) $($_.Enabled)" }
    Get-LocalGroup | ForEach-Object { $g = $_; "group: $($g.Name)" }
    Get-CimInstance Win32_UserProfile | ForEach-Object { "profile: $($_.SID)" }
    foreach ($d in $env:ProgramFiles, $env:ProgramData, "$env:SystemDrive\\Users", "$env:SystemRoot\\ServiceProfiles") { Get-ChildItem -Force $d -ErrorAction SilentlyContinue | ForEach-Object { "folder: $($_.FullName)" } }
    Get-ChildItem HKLM:\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application | ForEach-Object { "event source: $($_.PSChildName)" }`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, maxBuffer: 1 << 26 });
  return new Set(stdout.split(/\r?\n/).filter(Boolean));
}

/** The built package again, with another version and other files: {path: (text) => text}. */
function other(built, version, changes = {}) {
  const to = path.join(shelf, `package-${version}`);
  cpSync(path.join(built.folder, 'program'), to, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(to, 'manifest.json'), 'utf8'));
  manifest.version = version;
  for (const [f, change] of Object.entries({ 'server/package.json': (s) => s.replace(`"version": "${built.version}"`, `"version": "${version}"`), ...changes })) {
    const text = change(readFileSync(path.join(to, f), 'utf8'));
    writeFileSync(path.join(to, f), text);
    manifest.files[f] = createHash('sha256').update(text).digest('hex');
  }
  writeFileSync(path.join(to, 'manifest.json'), JSON.stringify(manifest));
  return to;
}

const setupOf = (source, times) => new Setup({ windows, source, times, say: (s) => say(`          ${s.replaceAll('\n', '\n          ')}`) });
const uri = () => ownUri({ dataDir: data, database: { own: { port: 27317 } } });
async function status() { const cookie = await signIn(url, ADMIN); return (await fetch(`${url}api/status`, { headers: { cookie } })).json(); }
const running = (what) => waitFor(what, async () => { const s = await status().catch(() => null); return s?.parts.every((p) => p.state === 'running') && s; }, 120_000);
const stored = () => (existsSync(recordings) ? readdirSync(recordings, { recursive: true }).filter((f) => f.endsWith('.ts')).length : 0);
/** The log of the supervisor since a moment. */
const log = () => readdirSync(path.join(data, 'logs')).filter((f) => f.startsWith('archivon-supervisor')).map((f) => readFileSync(path.join(data, 'logs', f), 'utf8')).join('').split('\n').filter(Boolean).map((l) => JSON.parse(l));
async function ownerOf(pid) { return (await run('powershell.exe', ['-NoProfile', '-Command', `$o = Invoke-CimMethod -InputObject (Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}') -MethodName GetOwner; "$($o.Domain)\\$($o.User)"`], { windowsHide: true })).stdout.trim(); }
const supervisorPid = async () => Number((await run('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:A_PROGRAM) -and $_.CommandLine -match 'supervisor.main\\.js' }).ProcessId`], { windowsHide: true, env: { ...process.env, A_PROGRAM: program } })).stdout.trim());

async function removeAll(before) {
  say('Removing');
  await check('the uninstaller removes service, program and data', async () => {
    await setupOf(shelf).remove(program, { alsoData: true });
    assert.equal(await windows.serviceState(NAME), null);
    assert.ok(!existsSync(program));
    assert.deepEqual(existsSync(data) ? readdirSync(data).sort() : [], ['backups', 'work'].filter((d) => existsSync(path.join(data, d))), 'only the working folder and backups stay');
  });
  // Made by this test only, so they may go.
  for (const d of [data, recordings]) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  if (!before) return;
  await check('this computer is as it was before', async () => {
    const now = await snapshot();
    const more = [...now].filter((x) => !before.has(x));
    const less = [...before].filter((x) => !now.has(x));
    const ours = more.filter((x) => /archivon/i.test(x) || x.includes(serviceSid(NAME)));
    assert.deepEqual(ours, []);
    return more.length || less.length ? `other programs changed something meanwhile: ${[...more.map((x) => `+ ${x}`), ...less.map((x) => `- ${x}`)].join('; ')}` : 'nothing was left or changed';
  });
}

async function installIt(source, firewall) {
  const network = { port: 8543, names: [windows.hostName()], certificate: 'own' };
  const answers = { name: NAME, title: 'Archivon (test)', program, data, workDir: path.join(data, 'work'), backupDir: path.join(data, 'backups'), localPort: 8580, databasePort: 27317, mongod: findMongod(), ffmpegDir: path.dirname((await findFfmpeg(null)).file), network, firewall };
  return check('it installs, starts, and answers over HTTPS', async () => {
    const r = await setupOf(source).install(answers);
    const db = new Database(uri());
    try { await new Accounts(db).addUser({ ...ADMIN, role: 'administrator' }); } finally { await db.close(); }
    await running('all parts');
    return r.address;
  });
}

async function addCamera() {
  const video = await makeVideo(tempDir(t));
  const c = camera(await freeUdpPort(), { name: 'Made-up' });
  send(t, video, c);
  mkdirSync(recordings, { recursive: true });
  await windows.protect(recordings, NAME);
  writeFileSync(path.join(data, 'locations.json'), JSON.stringify([{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Test', root: recordings, default: true }]));
  writeFileSync(path.join(data, 'sources.json'), JSON.stringify([c]));
}

if (!await windows.isAdministrator()) { console.error('Please open PowerShell with "Run as administrator" and start this again.'); process.exit(1); }
if (mode === 'clean') {
  // Only what Windows noted about a test service that is gone already.
  if (await windows.serviceState(NAME) !== null) { console.error(`The service ${NAME} still exists. Use "after-restart" instead.`); process.exit(1); }
  let code = 0;
  for (const [what, job] of [['the entry in the event log list', () => windows.deleteEventSource(NAME)], ['the empty profile', () => windows.deleteProfile(NAME)]]) {
    try { await job(); console.log(`  gone    ${what}`); } catch (e) { code = 1; console.log(`  STAYS   ${what}: ${e.message.split('\n')[0]}`); }
  }
  console.log(code ? 'Something stays. Restart Windows when it suits you, and run this once more.' : 'Everything is gone.');
  process.exit(code);
}
const k = createInterface({ input: process.stdin, output: process.stdout });
let firewall = null;
if (mode !== 'after-restart') {
  const there = [await windows.serviceState(NAME) && `the service ${NAME}`, ...[program, data, recordings].filter((d) => existsSync(d))].filter(Boolean);
  if (there.length) { console.error(`Something of an earlier test is still there: ${there.join(', ')}. Nothing was changed.`); process.exit(1); }
  console.log(`This installs Archivon as the service "${NAME}" for a test, with made-up pictures only.
  Folders: ${program}
           ${data}
           ${recordings}
  Ports on this computer: 8580, 8543, 27317
Other services, your MongoDB, Apache and the old system are not touched.
${mode === 'all' ? 'It takes about ten minutes, and everything is removed at the end.' : 'It stays until you have restarted Windows and started this again with "after-restart".'}`);
  if ((await k.question('Type "start" and Enter to begin: ')).trim() !== 'start') { console.log('Nothing was changed.'); process.exit(0); }
  if (mode === 'all' && (await k.question('May it also add one firewall rule (port 8543, this local network only) and remove it at the end? Type "yes" or just Enter for no: ')).trim() === 'yes') firewall = ['LocalSubnet'];
}
k.close();

const interrupted = () => { console.log(`\nStopped in the middle. Run "node test/on-windows.mjs after-restart" to remove what is there.`); process.exit(1); };
process.on('SIGINT', interrupted);
say(`Archivon on ${(await windows.system()).build} ${new Date().toISOString()}, ${mode}`);

if (mode === 'after-restart') {
  await check('Windows was restarted since the installation', async () => { const since = new Date(Date.now() - uptime() * 1000); const first = new Date(log()[0].time); assert.ok(since > first, `Windows last started at ${since.toLocaleString('sv-SE')}, before the installation. Please restart it ("Restart", not "Shut down") and try the whole part again`); });
  await check('the service started by itself with Windows', async () => { assert.equal(await waitFor('the service', async () => (await windows.serviceState(NAME)) === 'running' && 'running', 240_000), 'running'); await running('all parts'); });
  await check('how Windows ended it when it shut down', async () => {
    const all = log();
    const start = all.findLastIndex((l) => l.msg === 'starting');
    const last = all.slice(0, start);
    const orderly = last.slice(-6).some((l) => l.msg === 'the database has stopped');
    return `${orderly ? 'in order, with the database last' : 'cut off before everything had stopped'}. Last entry: ${last.at(-1)?.time} ${last.at(-1)?.msg}`;
  });
  const before = existsSync(path.join(shelf, 'before.json')) ? new Set(JSON.parse(readFileSync(path.join(shelf, 'before.json'), 'utf8'))) : null;
  await removeAll(before);
} else {
  const before = await snapshot();
  say(`Noted ${before.size} services, firewall rules, users, profiles and folders.`);
  const built = await buildRelease({ out: shelf, zip: false });
  mkdirSync(shelf, { recursive: true });
  writeFileSync(path.join(shelf, 'before.json'), JSON.stringify([...before]));
  try {
    say('Installing');
    if (await installIt(path.join(built.folder, 'program'), firewall)) {
      if (!rehearsal) await check('the service has an account of its own, without administrator rights', async () => { const o = await ownerOf(await supervisorPid()); assert.equal(o.toLowerCase(), `nt service\\${NAME}`); return o; });
      if (!rehearsal) await check('the data folder is closed for ordinary users', async () => {
        const sddl = (await run('powershell.exe', ['-NoProfile', '-Command', '(Get-Acl -LiteralPath $env:A_DIR).Sddl'], { windowsHide: true, env: { ...process.env, A_DIR: data } })).stdout;
        assert.match(sddl, /D:P/); assert.doesNotMatch(sddl, /;;;(?:BU|AU|WD|IU)\)/);
      });
      if (firewall && !rehearsal) await check('the firewall rule is there, for the local network only', async () => { const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `$r = Get-NetFirewallRule -DisplayName 'Archivon (${NAME})'; "$(($r | Get-NetFirewallAddressFilter).RemoteAddress) $(($r | Get-NetFirewallPortFilter).LocalPort)"`], { windowsHide: true }); assert.equal(stdout.trim(), 'LocalSubnet 8543'); });
      await addCamera();
      await check('it records as a service, and stores the files', async () => { await waitFor('two stored files', () => stored() >= 2, 240_000); return `${stored()} files`; });
      if (mode === 'all') {
        await check('it stops in order, with the database last', async () => {
          const begin = Date.now();
          await windows.stopService(NAME);
          const ms = Date.now() - begin;
          const last = log().slice(-6);
          assert.ok(last.some((l) => l.msg === 'the database has stopped'), last.map((l) => l.msg).join(', '));
          assert.ok(!log().some((l) => /not stop in time/.test(l.msg)));
          return `${(ms / 1000).toFixed(1)} s`;
        });
        await check('it starts again', async () => { await windows.startService(NAME); await running('all parts'); });
        await check('after a crash, Windows starts it again', async () => {
          const pid = await supervisorPid();
          process.kill(pid, 'SIGKILL');
          await waitFor('another one', async () => { const p = await supervisorPid(); return p && p !== pid; }, 120_000);
          await running('all parts');
        });
        const backup = async () => { const dir = path.join(program, 'versions'); const v = readdirSync(dir).sort()[0]; await run(path.join(dir, v, 'node', 'node.exe'), [path.join(dir, v, 'server', 'src', 'tools', 'backup.js')], { windowsHide: true, env: { ...process.env, ARCHIVON_CONFIG: path.join(data, 'app.json') } }); };
        await check('an update', async () => { const r = await setupOf(other(built, '1.0.1')).update(program, { backup }); await running('all parts'); return `recording stopped for ${(r.stoppedMs / 1000).toFixed(1)} s`; });
        await check('a broken update goes back by itself', async () => {
          const bad = other(built, '1.0.2', { 'server/src/supervisor/main.js': (s) => `throw new Error('broken on purpose');\n${s}` });
          await assert.rejects(setupOf(bad, { startMs: 30_000 }).update(program, { backup }), /1\.0\.2 failed, and version 1\.0\.1 runs again/);
          await running('the old version');
        });
        await check('it still records', async () => { const n = stored(); await waitFor('a new file', () => stored() > n, 180_000); });
      }
    }
  } finally {
    if (mode === 'all' && existsSync(path.join(program, 'installed.json'))) await removeAll(before);
  }
}

for (const fn of undo.reverse()) await fn();
if (rehearsal) rmSync(rehearsal, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
if (mode !== 'restart') rmSync(shelf, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
say(failed ? `${failed} checks failed.` : mode === 'restart' ? 'Ready. Now restart Windows, wait five minutes, and start this again with "after-restart".' : 'Everything is good.');
console.log(`The report is in ${report}`);
process.exit(failed ? 1 : 0);
