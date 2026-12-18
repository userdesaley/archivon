import path from 'node:path';
import { z } from 'zod';
import { ListError, readList } from '../shared/list-file.js';

const schema = z.strictObject({
  id: z.uuid({ error: 'must be a UUID' }),
  name: z.string().trim().min(1).max(80),
  root: z.string().max(200).regex(/^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.][^\\/]*\\[^\\/]+)/, { error: 'must be a complete folder, such as D:\\Recordings or \\\\server\\share' }).transform((p) => path.win32.resolve(p)), // clean-ok: a made-up share
  default: z.boolean().default(false),
  cleanupDays: z.int().min(1).max(3650).optional(),             // only for display: how long the owner's own cleanup tool keeps files
});

const inside = (a, b) => { const r = path.win32.relative(b.toLowerCase(), a.toLowerCase()); return r === '' || (!r.startsWith('..') && !path.win32.isAbsolute(r)); };
const overlap = (a, b) => inside(a, b) || inside(b, a);

/** Reads the list of storage folders. `workDir` may not be in one of them, because cleanup tools work there. */
export function parseLocations(json, workDir) {
  const { list, label } = readList(json, schema, 'folder', (raw) => raw?.name);
  const lines = [];
  list.forEach((l, i) => {
    for (let k = 0; k < i; k += 1) {
      if (list[k].id.toLowerCase() === l.id.toLowerCase()) lines.push(`${label(i)}: id: already used by ${label(k)}`);
      if (overlap(list[k].root, l.root)) lines.push(`${label(i)}: root: is the same folder as, or inside, or around ${label(k)}`);
    }
    if (overlap(l.root, workDir)) lines.push(`${label(i)}: root: may not be inside or around the working folder of Archivon`);
  });
  const defaults = list.filter((l) => l.default).length;
  if (list.length && defaults !== 1) lines.push(`default: exactly one folder needs "default": true, but ${defaults} have it`);
  if (lines.length) throw new ListError(lines);
  return list;
}
