import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';
import { findMongod, mongodArgs } from '../../scripts/mongod.mjs';
import { Accounts } from '../src/shared/accounts.js';
import { Database } from '../src/shared/database.js';
import { findProgram } from '../src/shared/programs.js';

/** The one that Archivon ships. The tests make their pictures with another one, from PATH, because this one has no x264. */
export const FFMPEG = findProgram(null, 'ffmpeg.exe');
const MAIN = path.join(import.meta.dirname, '..', 'src', 'supervisor', 'main.js');

const cleanups = new WeakMap();
/** Runs after the test, last added first, so programs stop before their folder is removed. */
export function cleanup(t, fn) {
  if (!cleanups.has(t)) {
    cleanups.set(t, []);
    t.after(async () => { for (const f of cleanups.get(t).reverse()) await f(); });
  }
  cleanups.get(t).push(fn);
}

export function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'archivon-test-'));
  cleanup(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return dir;
}

export const settings = (over = {}) => ({
  dataDir: '.',
  web: { host: '127.0.0.1', port: 8480, basePath: '/', ...over.web },
  logs: { level: 'info', maxFileMb: 100, keepFiles: 14, ...over.logs },
});

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export async function waitFor(what, check, limitMs = 60_000) {
  const end = Date.now() + limitMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited ${limitMs} ms for: ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the real program in a console of its own, as a Windows service would. */
export function runArchivon(t, configFile) {
  const child = spawn(process.execPath, [MAIN, '--config', configFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const app = { child, out: '', err: '', code: null };
  child.stdout.on('data', (d) => { app.out += d; });
  child.stderr.on('data', (d) => { app.err += d; });
  app.ended = new Promise((resolve) => {
    child.once('exit', (code) => { app.code = code; resolve(code); });
  });
  cleanup(t, () => {
    if (app.code === null) child.kill('SIGKILL');
    return app.ended;
  });
  return app;
}

export const ADMIN = { username: 'admin', password: 'made-up-for-tests' }; // clean-ok: only for tests

/** Makes an administrator and returns a function that signs in and reads the status, or gives null. */
export async function watchStatus(url, uri) {
  const db = new Database(uri);
  await new Accounts(db).addUser({ ...ADMIN, role: 'administrator' }).catch((e) => { if (e.code !== 'username-taken') throw e; });
  await db.close();
  let cookie = null;
  return async () => {
    try {
      cookie ??= await signIn(url, ADMIN);
      const res = await fetch(`${url}api/status`, { headers: { cookie } });
      if (!res.ok) return null;
      const s = await res.json();
      return { ...s, status: s.parts.length && s.parts.every((p) => p.state === 'running') ? 'ok' : 'degraded' };
    } catch {
      return null;
    }
  };
}

/** Signs in as a browser does, and returns the cookie. */
export async function signIn(url, user) {
  const res = await fetch(`${url}api/sign-in`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify(user) });
  if (!res.ok) throw new Error(`sign-in: ${res.status} ${await res.text()}`);
  return res.headers.get('set-cookie').split(';')[0];
}

export async function startArchivon(t, dir, sources, { database, locations, network, live } = {}) {
  database ??= (await startDatabase(t)).uri('app');
  if (sources) writeFileSync(path.join(dir, 'sources.json'), JSON.stringify(sources));
  if (locations) writeFileSync(path.join(dir, 'locations.json'), JSON.stringify(locations));
  const port = await freePort();
  const file = path.join(dir, 'app.json');
  writeFileSync(file, JSON.stringify({ ...settings({ web: { port, ...(network ? { network } : {}) } }), database: { uri: database }, ...(live ? { live } : {}) }));
  const app = runArchivon(t, file);
  app.file = file;
  app.url = `http://127.0.0.1:${port}/`;
  app.health = await watchStatus(app.url, database);
  app.part = (health, name) => health.parts.find((p) => p.name === name);
  app.first = await waitFor(`all parts to run\n${app.err}`, async () => {
    const h = await app.health();
    return h?.status === 'ok' && h;
  }, 60_000);
  return app;
}

const ENDED_BY_KEY = 0xC000013A;
/** Presses Ctrl+C ('c') or Ctrl+Break ('break') in the console of another process. */
export async function press(key, pid) {
  try {
    await promisify(execFile)('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(import.meta.dirname, 'fixtures', 'press-key.ps1'), '-Key', key, '-TargetId', String(pid),
    ], { windowsHide: true });
  } catch (e) {
    // Unlike Ctrl+C, Ctrl+Break can't be ignored by the helper itself, so it ends too. The key was pressed.
    if (key !== 'break' || e.code !== ENDED_BY_KEY) throw e;
  }
}

/**
 * Some terminals, such as a background job in Git Bash, make every program they start ignore Ctrl+C.
 * Archivon can't change that, so the test first finds out whether the key works here at all.
 */
export async function ctrlCWorksHere() {
  const child = spawn(process.execPath, ['-e', `
    process.on('SIGINT', () => process.exit(5)); console.log('ready'); setTimeout(() => {}, 60000);
  `], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = once(child, 'exit');
  await once(child.stdout, 'data');
  await press('c', child.pid);
  const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
  const [code] = await ended;
  clearTimeout(timer);
  return code === 5;
}

// --- made-up cameras

const run = promisify(execFile);

export async function freeUdpPort() {
  const s = dgram.createSocket('udp4');
  await new Promise((resolve) => { s.bind(0, '127.0.0.1', resolve); });
  const { port } = s.address();
  await new Promise((resolve) => { s.close(resolve); });
  return port;
}

export async function makeVideo(dir, { seconds = 20, keyframeEvery = 25 } = {}) {
  const file = path.join(dir, `video-${keyframeEvery}.mp4`);
  await run('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast',
    '-b:v', '300k', '-x264-params', `keyint=${keyframeEvery}:min-keyint=${keyframeEvery}:scenecut=0`, file], { windowsHide: true });
  return file;
}

let count = 0;
export const camera = (port, over = {}) => ({
  id: `00000000-0000-4000-8000-${String(count += 1).padStart(12, '0')}`, slug: `cam-${count}`, name: `מצלמה ${count}`,
  protocol: 'udp-unicast', address: '127.0.0.1', port, ...over,
});

/** Sends the video again and again in real time, as a camera does. Nothing leaves this computer. */
export function send(t, video, { address, port }) {
  const only = address.startsWith('127.') ? '' : '&localaddr=127.0.0.1&ttl=0';
  const child = spawn('ffmpeg', ['-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', video, '-c', 'copy', '-f', 'mpegts', `udp://${address}:${port}?pkt_size=1316${only}`], { windowsHide: true, stdio: 'ignore' });
  const ended = once(child, 'exit');
  const stop = async () => { child.kill(); await ended; };
  cleanup(t, stop);
  return stop;
}

/** Counts the pictures in a file. 0 means that it can not be read. */
export async function pictures(file) {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file], { windowsHide: true });
    return Number.parseInt(stdout, 10) || 0;
  } catch {
    return 0;
  }
}

/** Every recorded file under a folder, oldest first. */
export const recordings = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.ts')).sort().map((f) => path.join(dir, f));

/** Stops a process from running, without ending it. */
export const freeze = (pid) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-File', path.join(import.meta.dirname, 'fixtures', 'freeze.ps1'), '-TargetId', String(pid)], { windowsHide: true });

// --- a database of our own

/** Starts an empty MongoDB. `uri(name)` gives the address of a database in it. */
export async function startDatabase(t) {
  const dir = tempDir(t);
  const port = await freePort();
  const data = path.join(dir, 'db');
  mkdirSync(data);
  const db = { child: null, uri: (name) => `mongodb://127.0.0.1:${port}/${name}` };
  db.start = async () => {
    db.child = spawn(findMongod(), mongodArgs(data, port, path.join(dir, 'db.log')), { windowsHide: true, stdio: 'ignore' });
    db.ended = once(db.child, 'exit');
    const client = new MongoClient(db.uri('admin'), { serverSelectionTimeoutMS: 30_000 });
    await client.db().command({ ping: 1 });
    await client.close();
  };
  db.stop = async () => { db.child.kill('SIGKILL'); await db.ended; };
  cleanup(t, () => db.stop());
  await db.start();
  return db;
}
