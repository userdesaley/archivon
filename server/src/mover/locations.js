import path from 'node:path';
import { z } from 'zod';
import { readList } from '../shared/list-file.js';
import { shareOf } from '../shared/network-path.js';

const schema = z.strictObject({
  id: z.uuid({ error: 'must be a UUID' }),
  name: z.string().trim().min(1).max(80),
  root: z.string().max(200).regex(/^(?:[A-Za-z]:[\\/]|\\\\[^\\/?.][^\\/]*\\[^\\/]+)/, { error: 'must be a complete folder, such as D:\\Recordings or \\\\server\\share' }).transform((p) => path.win32.resolve(p)), // clean-ok: a made-up share
  // The user for a network folder. The password is not here, but encrypted in folder-secrets.json.
  login: z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f"/:*?<>|]+$/).optional(),
  default: z.boolean().default(false),
  // Recordings of the old system. Archivon reads them there, and never writes into this folder.
  readOnly: z.literal(true).optional(),
  cleanupDays: z.int().min(1).max(3650).optional(),             // only for display: how long the owner's own cleanup tool keeps files
});

const inside = (a, b) => { const r = path.win32.relative(b.toLowerCase(), a.toLowerCase()); return r === '' || (!r.startsWith('..') && !path.win32.isAbsolute(r)); };
const overlap = (a, b) => inside(a, b) || inside(b, a);

/** Reads the list of storage folders. `workDir` may not be in one of them, because cleanup tools work there. */
export function parseLocations(json, workDir) {
  const { list, label, mistake, finish } = readList(json, schema, 'folder', (raw) => raw?.name);
  list.forEach((l, i) => {
    for (let k = 0; k < i; k += 1) {
      if (list[k].id.toLowerCase() === l.id.toLowerCase()) mistake(i, 'id', 'duplicate', `id: already used by ${label(k)}`);
      if (overlap(list[k].root, l.root)) mistake(i, 'root', 'overlap', `root: is the same folder as, or inside, or around ${label(k)}`);
    }
    if (l.login && !shareOf(l.root)) mistake(i, 'login', 'local', 'login: only a network folder has a user');
    if (overlap(l.root, workDir)) mistake(i, 'root', 'overlap', 'root: may not be inside or around the working folder of Archivon');
  });
  const defaults = list.filter((l) => l.default).length;
  list.forEach((l, i) => { if (l.readOnly && l.default) mistake(i, 'default', 'invalid', 'default: a read-only folder can\'t be the default'); });
  if (list.some((l) => !l.readOnly) && defaults !== 1) mistake(null, 'default', 'one-default', `default: exactly one folder needs "default": true, but ${defaults} have it`);
  return finish();
}
