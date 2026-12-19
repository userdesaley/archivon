import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';

/** FFmpeg comes with Archivon: in the package, or in the folder of the development copy. */
const OWN = [path.join(ROOT, 'ffmpeg'), path.join(ROOT, 'vendor', 'ffmpeg', 'bin')];

/** Finds a program in a given folder, or without one, the one that came with Archivon, and then in the folders of PATH. */
export function findProgram(dir, name) {
  const places = dir ? [path.resolve(dir)] : [...OWN, ...(process.env.PATH ?? '').split(path.delimiter).filter((p) => path.isAbsolute(p))];
  const file = places.map((p) => path.join(p, name)).find((f) => existsSync(f));
  if (!file) throw new Error(dir ? `${name} is not in ${dir}` : `${name} is in none of the folders of PATH`);
  return file;
}
