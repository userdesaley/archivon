import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { Supervisor } from '../src/supervisor/supervisor.js';
import { cleanup, isAlive, settings, tempDir, waitFor } from './helpers.js';

const ENTRY = path.join(import.meta.dirname, 'fixtures', 'worker.js');
const FAST = { heartbeatMs: 200, silentMs: 20_000, restartMs: [100, 200, 400, 800], healthyMs: 60_000 };

function create(t, faults, timing = {}) {
  const lines = [];
  const write = (data, msg) => lines.push({ ...data, msg });
  const names = Object.keys(faults);
  const s = new Supervisor({
    config: { ...settings(), dataDir: tempDir(t) },
    log: { info: write, warn: write, error: write },
    workers: names.map((name) => ({ name, entry: ENTRY, args: [name, faults[name]], stopMs: 500 })),
    stopOrder: [...names].reverse(),
    timing: { ...FAST, ...timing },
  });
  cleanup(t, () => s.stop());
  const get = (name) => s.status().find((w) => w.name === name);
  const running = (name) => waitFor(`${name} to run`, () => get(name).state === 'running' && get(name).pid);
  const waits = (name) => lines.filter((l) => l.worker === name && l.waitMs !== undefined).map((l) => l.waitMs);
  return { s, lines, get, running, waits };
}

test('a frozen worker is ended and started again; the others are left alone', async (t) => {
  // A long limit, because the good worker must not look frozen while other tests keep the computer busy.
  const { s, get, running, lines } = create(t, { good: '', bad: 'freeze' }, { silentMs: 8000 });
  s.start();
  const [good, bad] = await Promise.all([running('good'), running('bad')]);
  await waitFor('a new process', () => get('bad').pid && get('bad').pid !== bad);
  assert.ok(lines.some((l) => l.worker === 'bad' && l.msg.includes('frozen')));
  assert.ok(!isAlive(bad));
  assert.equal(get('good').pid, good);
  assert.equal(get('good').restarts, 0);
});

test('a worker that starts slowly is left alone, but not for ever', async (t) => {
  const patient = create(t, { slow: 'slow-start' }, { silentMs: 1000, startMs: 60_000 });
  patient.s.start();
  await patient.running('slow');
  assert.equal(patient.get('slow').restarts, 0);
  const strict = create(t, { slow: 'slow-start' }, { silentMs: 500, startMs: 1500 });
  strict.s.start();
  await waitFor('it to be ended', () => strict.get('slow').restarts > 0);
});

test('a worker that keeps failing is tried more and more slowly', async (t) => {
  const { s, get, waits } = create(t, { bad: 'crash' });
  s.start();
  await waitFor('six failures', () => waits('bad').length >= 6);
  assert.deepEqual(waits('bad').slice(0, 6), [100, 200, 400, 800, 800, 800]);
  assert.ok(get('bad').restarts >= 6);
});

test('the waits start again only after a time of normal work', async (t) => {
  const short = create(t, { a: '' }, { healthyMs: 150 });
  const long = create(t, { a: '' });
  for (const { s, get, running } of [short, long]) {
    s.start();
    for (let i = 0; i < 2; i += 1) {
      const pid = await running('a');
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      process.kill(pid, 'SIGKILL');
      await waitFor('the failure to be noticed', () => get('a').pid !== pid);
    }
  }
  assert.deepEqual(short.waits('a'), [100, 100]);
  assert.deepEqual(long.waits('a'), [100, 200]);
});

test('workers stop one after the other, and a stuck one is ended', async (t) => {
  const { s, running, lines } = create(t, { first: '', second: 'never-stops', third: '' });
  s.start();
  const pids = await Promise.all(['first', 'second', 'third'].map(running));
  const steps = [];
  s.on('change', (status) => steps.push(status.map((w) => w.state).join(' ')));
  await s.stop();
  assert.deepEqual(steps, [
    'running running stopping', 'running running stopped',
    'running stopping stopped', 'running stopped stopped',
    'stopping stopped stopped', 'stopped stopped stopped',
  ]);
  assert.ok(lines.some((l) => l.worker === 'second' && l.msg.includes('did not stop in time')));
  assert.deepEqual(pids.filter(isAlive), []);
});

test('stopping while a worker waits for its next try does not start it again', async (t) => {
  const { s, get, waits } = create(t, { bad: 'crash' }, { restartMs: [300] });
  s.start();
  await waitFor('a failure', () => get('bad').state === 'restarting');
  await s.stop();
  const tries = waits('bad').length;
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  assert.equal(waits('bad').length, tries);
  assert.equal(get('bad').state, 'stopped');
});
