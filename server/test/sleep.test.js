import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { Supervisor } from '../src/supervisor/supervisor.js';
import { cleanup, settings, tempDir, waitFor } from './helpers.js';

// In a file of its own, because it stops this whole process for a moment.
test('workers are not restarted when the computer itself was asleep', async (t) => {
  const log = { info() {}, warn() {}, error() {} };
  const s = new Supervisor({
    config: { ...settings(), dataDir: tempDir(t) },
    log,
    workers: [{ name: 'a', entry: path.join(import.meta.dirname, 'fixtures', 'worker.js'), args: ['a', ''], stopMs: 2000 }],
    stopOrder: ['a'],
    timing: { heartbeatMs: 200, silentMs: 4000 },
  });
  cleanup(t, () => s.stop());
  s.start();
  await waitFor('the worker to run', () => s.status()[0].state === 'running');
  const before = s.status();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4600);
  await new Promise((resolve) => { setTimeout(resolve, 1700); });      // two more checks
  assert.deepEqual(s.status(), before);
});
