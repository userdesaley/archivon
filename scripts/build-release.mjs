// Makes the package for a server: npm run release. The result is dist/archivon-<version>-win-x64.zip
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNative } from './build-native.mjs';
import { buildUi } from './build-ui.mjs';
import { fetchVendor, NODE_VERSION, vendor } from './fetch-vendor.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (f) => readFileSync(f, 'utf8');
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const filesIn = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(dir, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();

const SOURCE = 'ffmpeg-n8.1.4-43-gfc652537fd-source.tar.gz';

/** The licence texts of everything that is inside, as their authors ask for. */
function notices(app) {
  const parts = [`THIRD-PARTY SOFTWARE IN ARCHIVON\n\nArchivon itself has the MIT licence, see LICENSE. It contains the following software of others.\nMongoDB is not included. The installer gets it from MongoDB, under its own licence, the SSPL:\nhttps://www.mongodb.com/legal/licensing/server-side-public-license\n\nThis software uses FFmpeg (https://ffmpeg.org) under the LGPL version 3. It is not changed, its programs and libraries are files of\ntheir own in the folder "ffmpeg", and they may be replaced by others. Its source code is offered beside this package, as\n${SOURCE}.`];
  const add = (name, text) => parts.push(`${'='.repeat(100)}\n${name}\n${'='.repeat(100)}\n\n${text.trim()}`);
  add(`Node.js ${NODE_VERSION}`, read(path.join(vendor, 'node', 'LICENSE')));
  add('WinSW 2.12.0 (MIT)', 'Copyright (c) 2008-2020 Kohsuke Kawaguchi, Sun Microsystems, Inc., CloudBees, Inc., Oleg Nenashev and other contributors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.');
  add('FFmpeg n8.1.4-43-gfc652537fd (LGPL version 3), built by https://github.com/BtbN/FFmpeg-Builds', read(path.join(vendor, 'ffmpeg', 'LICENSE.txt')));
  const missing = [];
  const packages = (modules, names) => {
    for (const name of names) {
      const dir = path.join(modules, name);
      const p = JSON.parse(read(path.join(dir, 'package.json')));
      const file = readdirSync(dir).find((f) => /^(?:licen[cs]e|copying)/i.test(f));
      const apache = file ? null : readdirSync(dir).find((f) => /^readme/i.test(f));
      const text = file ? read(path.join(dir, file)) : read(path.join(dir, apache ?? 'package.json')).match(/(?:^|\n)#+ *licen[cs]e[^]*$/i)?.[0] ?? '';
      if (!p.license || text.trim().length < 20) missing.push(name);
      add(`${p.name} ${p.version} (${p.license})`, text || `Licence: ${p.license}`);
    }
  };
  const all = (modules) => readdirSync(modules).filter((n) => !n.startsWith('.')).flatMap((n) => (n.startsWith('@') ? readdirSync(path.join(modules, n)).map((m) => `${n}/${m}`) : [n]));
  packages(path.join(app, 'server', 'node_modules'), all(path.join(app, 'server', 'node_modules')));
  // These are built into the interface.
  packages(path.join(root, 'ui', 'node_modules'), ['vue', 'hls.js', 'mpegts.js', 'es6-promise', 'events', '@lucide/vue', '@fontsource/ibm-plex-mono', '@fontsource/ibm-plex-sans', '@fontsource/ibm-plex-sans-hebrew']);
  if (missing.length) console.log(`Without a licence text of their own, only its name is listed: ${missing.join(', ')}`);
  return `${parts.join('\n\n')}\n`;
}

/** Builds into `out` and returns {folder, zip, version}. `version` is another one only for tests. */
export async function buildRelease({ out = path.join(root, 'dist'), version = null, zip = true, ui = true } = {}) {
  await fetchVendor();
  if (ui) buildUi();
  buildNative();
  const pack = JSON.parse(read(path.join(root, 'server', 'package.json')));
  if (version) pack.version = version;
  const folder = path.join(out, `archivon-${pack.version}`);
  rmSync(folder, { recursive: true, force: true });
  const app = path.join(folder, 'program');
  mkdirSync(path.join(app, 'server'), { recursive: true });
  for (const d of ['src', 'public', 'native']) cpSync(path.join(root, 'server', d), path.join(app, 'server', d), { recursive: true });
  delete pack.devDependencies; delete pack.scripts;
  writeFileSync(path.join(app, 'server', 'package.json'), `${JSON.stringify(pack, null, 2)}\n`);
  for (const d of ['brand', 'i18n', 'config']) cpSync(path.join(root, d), path.join(app, d), { recursive: true });
  // Only what runs on the server. Tools of the developers stay here.
  const lock = JSON.parse(read(path.join(root, 'server', 'package-lock.json')));
  for (const [p, info] of Object.entries(lock.packages)) {
    if (!p || info.dev || p.split('node_modules/').length > 2) continue;
    // Without what only developers read. It is more than half of all files.
    cpSync(path.join(root, 'server', p), path.join(app, 'server', p), { recursive: true, filter: (f) => !/\.(?:map|d\.[cm]?ts|ts|markdown)$/.test(f) && !/[\\/]zod[\\/]src(?:[\\/]|$)/.test(f) });
  }
  if (filesIn(app).some((f) => f.endsWith('.node'))) throw new Error('a package has a part that is made for one computer only');
  mkdirSync(path.join(app, 'node')); mkdirSync(path.join(app, 'service'));
  cpSync(path.join(vendor, 'node', 'node.exe'), path.join(app, 'node', 'node.exe'));
  mkdirSync(path.join(app, 'ffmpeg'));
  for (const f of readdirSync(path.join(vendor, 'ffmpeg', 'bin'))) if (f !== 'ffplay.exe') cpSync(path.join(vendor, 'ffmpeg', 'bin', f), path.join(app, 'ffmpeg', f));
  cpSync(path.join(vendor, 'ffmpeg', 'LICENSE.txt'), path.join(app, 'ffmpeg', 'LICENSE.txt'));
  cpSync(path.join(vendor, 'winsw.exe'), path.join(app, 'service', 'winsw.exe'));
  cpSync(path.join(root, 'LICENSE'), path.join(app, 'LICENSE'));
  writeFileSync(path.join(app, 'THIRD-PARTY-NOTICES.txt'), notices(app));
  cpSync(path.join(app, 'THIRD-PARTY-NOTICES.txt'), path.join(app, 'server', 'public', 'licences.txt'));   // for the page "About"
  for (const [from, to] of [['packaging/install.ps1', 'install.ps1'], ['LICENSE', 'LICENSE.txt'], ['TERMS.md', 'TERMS.md'], ['docs/install.md', 'INSTALL.md'], ['docs/operate.md', 'OPERATE.md']]) if (existsSync(path.join(root, from))) cpSync(path.join(root, from), path.join(folder, to));
  // The installer compares every file with this list.
  writeFileSync(path.join(app, 'manifest.json'), `${JSON.stringify({ version: pack.version, node: NODE_VERSION, files: Object.fromEntries(filesIn(app).map((f) => [f, sha(path.join(app, f))])) }, null, 1)}\n`);
  const result = { folder, version: pack.version, zip: null };
  if (zip) {
    result.zip = path.join(out, `archivon-${pack.version}-win-x64.zip`);
    rmSync(result.zip, { force: true });
    const r = spawnSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', result.zip, '-C', out, path.basename(folder)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    writeFileSync(`${result.zip}.sha256`, `${sha(result.zip)}  ${path.basename(result.zip)}\n`);
  }
  return result;
}

/** The icon near the clock and the window for network access, made with the compiler that is part of Windows. */
export const buildTray = (out) => compile(path.join(out, 'ArchivonTray.exe'), 'tray/Tray.cs', ['System.ServiceProcess']);
export const buildNetwork = (out) => compile(path.join(out, 'ArchivonNetwork.exe'), 'network/Network.cs', ['System.Web.Extensions'], [`/win32manifest:${path.join(root, 'packaging', 'network', 'app.manifest')}`]);

function compile(file, source, libraries, more = []) {
  const ico = path.join(root, 'brand', 'logo.ico');
  const r = spawnSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', '/target:winexe', '/optimize+', '/codepage:65001', `/win32icon:${ico}`, `/resource:${ico},logo.ico`, `/out:${file}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', ...libraries.map((l) => `/r:${l}.dll`), ...more, path.join(root, 'packaging', source)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  return file;
}

/** The one file for everybody: the same package in a Setup window. `define` is only for tests. */
export function buildSetup({ folder, version, out, define = [] }) {
  const name = `Archivon-Setup-${version}`;
  const r = spawnSync(path.join(vendor, 'innosetup', 'ISCC.exe'), ['/Qp', `/DTray=${buildTray(out)}`, `/DNetwork=${buildNetwork(out)}`, `/DVersion=${version}`, `/DPackage=${folder}`, `/O${out}`, `/F${name}`, ...define.map((d) => `/D${d}`), path.join(root, 'packaging', 'setup.iss')], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stdout + r.stderr);
  const file = path.join(out, `${name}.exe`);
  writeFileSync(`${file}.sha256`, `${sha(file)}  ${name}.exe\n`);
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { zip, folder, version } = await buildRelease();
  const out = path.dirname(zip);
  const setup = buildSetup({ folder, version, out });
  cpSync(path.join(vendor, 'ffmpeg-source.tar.gz'), path.join(out, SOURCE));
  console.log(`${setup}\n  ${(statSync(setup).size / 1e6).toFixed(0)} MB`);
  console.log(`${zip}\n  ${(statSync(zip).size / 1e6).toFixed(0)} MB, ${filesIn(folder).length} files\n  ${read(`${zip}.sha256`).trim()}`);
}
