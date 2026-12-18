import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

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

export async function waitFor(what, check, limitMs = 20_000) {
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

export async function startArchivon(t, dir) {
  const port = await freePort();
  const file = path.join(dir, 'app.json');
  writeFileSync(file, JSON.stringify(settings({ web: { port } })));
  const app = runArchivon(t, file);
  app.file = file;
  app.url = `http://127.0.0.1:${port}/`;
  app.health = async () => {
    try { return await (await fetch(`${app.url}health`)).json(); } catch { return null; }
  };
  app.part = (health, name) => health.parts.find((p) => p.name === name);
  app.first = await waitFor(`all parts to run\n${app.err}`, async () => {
    const h = await app.health();
    return h?.status === 'ok' && h;
  });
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
