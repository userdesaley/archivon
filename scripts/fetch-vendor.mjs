// Fetches what goes into the package or makes it, and checks that everything is exactly what was tested.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = 'v24.24.0';
export const FFMPEG = 'ffmpeg-n8.1.4-43-gfc652537fd-win64-lgpl-shared-8.1';
export const vendor = path.resolve(import.meta.dirname, '..', 'vendor');
const FILES = [
  { file: 'node.zip', url: `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-win-x64.zip`, sha256: '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' },
  // Not signed. This is the fingerprint of the file that was tested.
  { file: 'winsw.exe', url: 'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe', sha256: 'b5066b7bbdfba1293e5d15cda3caaea88fbeab35bd5b38c41c913d492aadfc4f' },
  // FFmpeg under the LGPL. Such builds disappear after a while, so keep the file, and the source below, with each release.
  { file: 'ffmpeg.zip', url: `https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-12-18-12-47/${FFMPEG}.zip`, sha256: '275ecd881e628915b1f3d523d2bff857139cd63de43ff7c1d97b43ea62732f50' },
  { file: 'ffmpeg-source.tar.gz', url: 'https://github.com/FFmpeg/FFmpeg/archive/fc652537fd.tar.gz', sha256: 'b16bb2c2a0affb8d50051d928d151b2879312e13a81f8fa3943b48fffdfcc56c' },
  { file: 'innosetup.exe', url: 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe', sha256: 'a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c' },
];

export async function fetchVendor() {
  mkdirSync(vendor, { recursive: true });
  for (const { file, url, sha256 } of FILES) {
    const to = path.join(vendor, file);
    if (!existsSync(to)) {
      console.log(`Fetching ${url}`);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      writeFileSync(to, Buffer.from(await res.arrayBuffer()));
    }
    const got = createHash('sha256').update(readFileSync(to)).digest('hex');
    if (got !== sha256) { rmSync(to); throw new Error(`${file} is not the file that was tested: ${got}`); }
  }
  const node = path.join(vendor, 'node');
  if (!existsSync(path.join(node, 'node.exe')) || spawnSync(path.join(node, 'node.exe'), ['--version'], { encoding: 'utf8' }).stdout.trim() !== NODE_VERSION) {
    rmSync(node, { recursive: true, force: true });
    const r = spawnSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(vendor, 'node.zip'), '-C', vendor], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    renameSync(path.join(vendor, `node-${NODE_VERSION}-win-x64`), node);
  }
  const ffmpeg = path.join(vendor, 'ffmpeg');
  if (!existsSync(path.join(ffmpeg, 'bin', 'ffmpeg.exe')) || !spawnSync(path.join(ffmpeg, 'bin', 'ffmpeg.exe'), ['-version'], { encoding: 'utf8' }).stdout.includes('n8.1.4-43-gfc652537fd')) {
    rmSync(ffmpeg, { recursive: true, force: true });
    const r = spawnSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', path.join(vendor, 'ffmpeg.zip'), '-C', vendor], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    renameSync(path.join(vendor, FFMPEG), ffmpeg);
  }
  const inno = path.join(vendor, 'innosetup');
  if (!existsSync(path.join(inno, 'ISCC.exe'))) {
    // "Portable": only into this folder, and nothing is noted in Windows.
    const r = spawnSync(path.join(vendor, 'innosetup.exe'), ['/PORTABLE=1', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER', '/NOICONS', `/DIR=${inno}`]);
    if (r.status !== 0) throw new Error(`Inno Setup could not be unpacked: ${r.status}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await fetchVendor();
