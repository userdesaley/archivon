// Builds the interface into server/public, when something in it changed.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNative } from './build-native.mjs';

const root = path.resolve(import.meta.dirname, '..');
const ui = path.join(root, 'ui');
const vite = path.join(ui, 'node_modules', 'vite', 'bin', 'vite.js');

const newest = (dir) => Math.max(...readdirSync(dir, { recursive: true }).map((f) => statSync(path.join(dir, f)).mtimeMs));

export function buildUi() {
  buildNative();
  const built = path.join(root, 'server', 'public', 'index.html');
  const changed = Math.max(newest(path.join(ui, 'src')), newest(path.join(ui, 'public')), newest(path.join(root, 'i18n')), ...['index.html', 'vite.config.js', 'package-lock.json'].map((f) => statSync(path.join(ui, f)).mtimeMs));
  if (existsSync(built) && statSync(built).mtimeMs > changed) return;
  if (!existsSync(vite)) {
    console.error('The interface can not be built, because its packages are missing. Run: npm run setup');
    process.exit(1);
  }
  console.log('Building the interface …');
  const { status, stderr, stdout } = spawnSync(process.execPath, [vite, 'build', '--logLevel', 'warn'], { cwd: ui, encoding: 'utf8', windowsHide: true });
  if (status !== 0) { console.error(stdout, stderr); process.exit(1); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildUi();
