import { existsSync } from 'node:fs';
import path from 'node:path';

/** Finds a program in a given folder, or in the folders of PATH when there is none. */
export function findProgram(dir, name) {
  const places = dir ? [path.resolve(dir)] : (process.env.PATH ?? '').split(path.delimiter).filter((p) => path.isAbsolute(p));
  const file = places.map((p) => path.join(p, name)).find((f) => existsSync(f));
  if (!file) throw new Error(dir ? `${name} is not in ${dir}` : `${name} is in none of the folders of PATH`);
  return file;
}
