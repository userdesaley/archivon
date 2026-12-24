// Builds the small programs that Node.js can't replace, when their source changed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'server', 'native');

const PROGRAMS = { 'Connect.cs': 'ArchivonConnect.exe', 'Cards.cs': 'ArchivonCards.exe' };

export function buildNative() {
  for (const [source, program] of Object.entries(PROGRAMS)) {
    const [from, to] = [path.join(dir, source), path.join(dir, 'bin', program)];
    if (existsSync(to) && statSync(to).mtimeMs > statSync(from).mtimeMs) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    const r = spawnSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/optimize+', '/codepage:65001', `/out:${to}`, from], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  }
}
