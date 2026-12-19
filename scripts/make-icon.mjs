// Makes brand/logo.ico, brand/logo-256.png and packaging/setup-side.png: node scripts/make-icon.mjs
// They are kept in git. Run it again only when the logo changes.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { vendor } from './fetch-vendor.mjs';

const brand = path.resolve(import.meta.dirname, '..', 'brand');
const ffmpeg = path.join(vendor, 'ffmpeg', 'bin', 'ffmpeg.exe');
const png = (width, height = width, svg = path.join(brand, 'logo.svg')) => {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-width', String(width), '-height', String(height), '-i', svg, '-frames:v', '1', '-pix_fmt', 'rgba', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { maxBuffer: 1 << 24 });
  if (r.status !== 0 || !r.stdout.length) throw new Error(String(r.stderr));
  return r.stdout;
};
const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
const pictures = sizes.map((s) => png(s));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((size, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(size % 256, e); head.writeUInt8(size % 256, e + 1); head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pictures[i].length, e + 8); head.writeUInt32LE(at, e + 12);
  at += pictures[i].length;
});
writeFileSync(path.join(brand, 'logo.ico'), Buffer.concat([head, ...pictures]));
writeFileSync(path.join(brand, 'logo-256.png'), pictures.at(-1));
const packaging = path.join(brand, '..', 'packaging');
writeFileSync(path.join(packaging, 'setup-side.png'), png(492, 942, path.join(packaging, 'setup-side.svg')));
