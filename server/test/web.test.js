import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { I18N_DIR } from '../src/shared/paths.js';
import { FIRST_ROLES } from '../src/shared/permissions.js';
import { statusFor } from '../src/web/status.js';

const as = (role, over) => ({ ...FIRST_ROLES.find((r) => r._id === role), ...over });
const cameras = (at) => ({ at, problems: [], cameras: [
  { id: 'a', slug: 'gate', name: 'Gate', groups: ['north'], pid: 7, state: 'healthy', cause: null, fps: 25, mbps: 1, lastDataMs: 100, writingSinceMs: 1, restarts: 0, nextTryMs: null },
  { id: 'b', slug: 'yard', name: 'Yard', groups: [], pid: 8, state: 'offline', cause: null, fps: null, mbps: null, lastDataMs: null, writingSinceMs: null, restarts: 3, nextTryMs: 5 },
] });
const part = { name: 'web', state: 'running', pid: 1, restarts: 0, nextTryAt: null };

test('the status shows only what the user may see', () => {
  const state = { parts: [part], reports: { cameras: cameras(Date.now()), storage: { at: Date.now(), problems: [], locations: [{ id: 'x', name: 'Disk' }] } } };
  const admin = statusFor(as('administrator'), state);
  assert.deepEqual(admin.recording.cameras.map((c) => c.pid), [7, 8]);
  assert.equal(admin.parts[0].pid, 1);
  assert.equal(admin.storage.locations.length, 1);
  assert.ok(!JSON.stringify(admin).includes('north'));
  const user = statusFor(as('user', { groups: ['north'] }), state);
  assert.deepEqual(user.recording.cameras.map((c) => c.name), ['Gate']);
  assert.deepEqual([user.storage, user.parts[0].pid, user.recording.cameras[0].pid], [null, null, null]);
  assert.deepEqual(statusFor(as('user', { groups: [] }), state).recording.cameras, []);
});

test('an old report is not shown as the present', () => {
  const now = Date.now();
  const s = statusFor(as('administrator'), { parts: [{ ...part, state: 'restarting', nextTryAt: now + 5000 }], reports: { cameras: cameras(now - 11_000) } }, now);
  assert.equal(s.recording.current, false);
  assert.deepEqual(s.recording.cameras.map((c) => c.state), ['unknown', 'unknown']);
  assert.equal(s.recording.cameras[0].fps, null);
  assert.equal(s.parts[0].nextTryInMs, 5000);
});

test('Hebrew and English have the same texts, and no product name is fixed in them', () => {
  const read = (f) => JSON.parse(readFileSync(path.join(I18N_DIR, f), 'utf8'));
  const [he, en] = [read('he.json'), read('en.json')];
  assert.deepEqual(Object.keys(he), Object.keys(en));
  assert.doesNotMatch(Object.values({ ...he }).concat(Object.values(en)).join(' '), /archivon|ארכיבון/i);
});
