// Builds the one small program that Node.js can't replace, when its source changed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'server', 'native');

export function buildNative() {
  const [from, to] = [path.join(dir, 'Connect.cs'), path.join(dir, 'bin', 'ArchivonConnect.exe')];
  if (existsSync(to) && statSync(to).mtimeMs > statSync(from).mtimeMs) return;
  mkdirSync(path.dirname(to), { recursive: true });
  const r = spawnSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/optimize+', '/codepage:65001', `/out:${to}`, from], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
}
