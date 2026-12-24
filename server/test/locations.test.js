import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { nameFor } from '../src/mover/location.js';
import { parseLocations } from '../src/mover/locations.js';
import { israelTime } from '../src/shared/israel-time.js';
import { ListError } from '../src/shared/list-file.js';

const A = { id: '00000000-0000-4000-8000-00000000000a', name: 'Local', root: 'D:\\Recordings', default: true };
const B = { id: '00000000-0000-4000-8000-00000000000b', name: 'NAS', root: '\\\\nas\\recordings' }; // clean-ok: a made-up share
const WORK = 'C:\\data\\work';
const mistakes = (list) => {
  try { parseLocations(JSON.stringify(list), WORK); } catch (e) { assert.ok(e instanceof ListError, e.stack); return e.lines; }
  return [];
};

test('a good list of storage folders is read', () => {
  const [a, b] = parseLocations(JSON.stringify([{ ...A, root: 'D:/Recordings/' }, { ...B, cleanupDays: 14 }]), WORK);
  assert.equal(a.root, 'D:\\Recordings');
  assert.deepEqual([b.default, b.cleanupDays], [false, 14]);
  assert.deepEqual(parseLocations('[]', WORK), []);
});

const WRONG = {
  id: ['x'],
  name: [''],
  cleanupDays: [0, 1.5, '14'],
  root: ['Recordings', '\\Recordings', 'D:', '\\\\nas', '\\\\?\\D:\\x', '..\\x', 'C:\\data', 'C:\\data\\work', 'c:\\DATA\\work\\sub', 'D:\\Recordings', 'd:\\recordings\\north', 'D:\\'],
};
for (const [field, values] of Object.entries(WRONG)) {
  test(`a wrong ${field} of a storage folder is named`, () => {
    for (const value of values) assert.match(mistakes([A, { ...B, [field]: value }]).join('\n') || 'accepted', new RegExp(`folder 2.*: ${field}: `), `${field}=${value}`);
  });
}

test('exactly one folder is the default, and no id is used twice', () => {
  assert.match(mistakes([{ ...A, default: false }])[0], /exactly one/);
  assert.match(mistakes([A, { ...B, default: true }])[0], /exactly one/);
  assert.match(mistakes([A, { ...B, id: A.id }])[0], /id: already used by folder 1/);
  assert.match(mistakes([{ ...A, delete: true }])[0], /delete/);
});

test('names and dates are right on both clock changes', () => {
  const at = (iso) => nameFor({ slug: 'gate', startUtc: new Date(iso) }).relPath;
  // In 2026 the clock goes forward on 27 March at 02:00, and back on 25 October at 02:00.
  assert.equal(at('2026-03-26T23:59:00Z'), 'gate/2026-03-27/gate_20260327T015900+0200.ts');
  assert.equal(at('2026-03-27T00:00:00Z'), 'gate/2026-03-27/gate_20260327T030000+0300.ts');
  assert.equal(at('2026-10-24T22:30:00Z'), 'gate/2026-10-25/gate_20261025T013000+0300.ts');
  assert.equal(at('2026-10-24T23:30:00Z'), 'gate/2026-10-25/gate_20261025T013000+0200.ts');
  assert.equal(at('2026-12-31T22:00:00Z'), 'gate/2027-01-01/gate_20270101T000000+0200.ts');
  assert.equal(nameFor({ slug: 'gate', startUtc: new Date('2026-12-18T19:30:00Z') }, 2).relPath, 'gate/2026-12-18/gate_20261218T213000+0200-2.ts');
  // Every minute of both days has a name of its own.
  for (const day of ['2026-03-26T22:00:00Z', '2026-10-24T21:00:00Z']) {
    const names = new Set(Array.from({ length: 1500 }, (_, i) => israelTime(Date.parse(day) + i * 60_000).stamp));
    assert.equal(names.size, 1500);
  }
});

test('a recording can be removed in one place only', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  // The installer is left out: it removes what it made itself, and its own tests check that nothing else goes.
  const found = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js') && !f.includes('public') && !f.replaceAll('\\', '/').startsWith('tools/setup/'))
    .flatMap((f) => [...readFileSync(path.join(src, f), 'utf8').matchAll(/\b(?:unlink|rm|rmSync|unlinkSync|truncate)\(/g)].map(() => f.replaceAll('\\', '/')));
  assert.deepEqual(found, ['mover/delete-recording.js', 'mover/remove-work-copy.js', 'mover/try-folder.js', 'tools/backup-work.js', 'tools/backup-work.js']);
});
