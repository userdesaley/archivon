import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { cleanup, ctrlCWorksHere, freePort, isAlive, press, runArchivon, settings, startArchivon, tempDir, waitFor } from './helpers.js';

// These tests run the real program with its real waiting times.

test('start, recover, refuse a second copy, and stop with Ctrl+C', async (t) => {
  const dir = tempDir(t);
  const app = await startArchivon(t, dir);
  const pids = Object.fromEntries(app.first.parts.map((p) => [p.name, p.pid]));
  assert.deepEqual(Object.keys(pids), ['recorder', 'indexer', 'web']);

  await t.test('a second copy refuses to start', async () => {
    const second = runArchivon(t, app.file);
    assert.equal(await second.ended, 3);
    assert.match(second.err, /already running/);
  });

  await t.test('a killed worker returns and the others keep their process', async () => {
    process.kill(pids.recorder, 'SIGKILL');
    const down = await waitFor('the page to show it', async () => {
      const h = await app.health();
      return h && app.part(h, 'recorder').state === 'restarting' && h;
    }, 5000);
    assert.equal(down.status, 'degraded');
    assert.ok(app.part(down, 'recorder').nextTryInMs <= 1000);
    const up = await waitFor('recovery', async () => {
      const h = await app.health();
      return h?.status === 'ok' && h;
    });
    assert.notEqual(app.part(up, 'recorder').pid, pids.recorder);
    assert.equal(app.part(up, 'recorder').restarts, 1);
    assert.equal(app.part(up, 'indexer').pid, pids.indexer);
    assert.equal(app.part(up, 'web').pid, pids.web);
    pids.recorder = app.part(up, 'recorder').pid;
  });

  await t.test('a killed web server returns while recording goes on', async () => {
    process.kill(pids.web, 'SIGKILL');
    const up = await waitFor('the page to return', async () => {
      const h = await app.health();
      return h?.status === 'ok' && app.part(h, 'web').pid !== pids.web && h;
    });
    assert.equal(app.part(up, 'recorder').pid, pids.recorder);
    pids.web = app.part(up, 'web').pid;
  });

  const key = await ctrlCWorksHere() ? 'c' : 'break';
  await t.test('it receives Ctrl+C', { skip: key === 'c' ? false : 'this terminal blocks Ctrl+C, so Ctrl+Break is used; run from PowerShell' }, () => {});

  await t.test('the key stops the parts in order and leaves nothing behind', async () => {
    await press(key, app.child.pid);
    const code = await waitFor('the program to end', () => app.code !== null && { code: app.code });
    assert.equal(code.code, 0, app.err);
    assert.deepEqual(Object.values(pids).filter(isAlive), []);
    const order = [...app.out.matchAll(/^(\w+): stopped\b/gm)].map((m) => m[1]);
    assert.deepEqual(order, ['web', 'recorder', 'indexer'], app.out);
    const logs = path.join(dir, 'logs');
    const text = readdirSync(logs).map((f) => readFileSync(path.join(logs, f), 'utf8')).join('');
    assert.doesNotMatch(text, /did not stop in time|"level":"fatal"/);
  });
});

test('when the supervisor is killed, its workers stop and a new start works', async (t) => {
  const dir = tempDir(t);
  const app = await startArchivon(t, dir);
  const pids = app.first.parts.map((p) => p.pid);
  app.child.kill('SIGKILL');
  await app.ended;
  await waitFor('the workers to stop', () => !pids.some(isAlive), 5000);
  const again = await startArchivon(t, dir);
  assert.equal(again.first.status, 'ok');
  await press('break', again.child.pid);
  assert.equal(await again.ended, 0);
});

test('a wrong settings file stops the start with a clear message', async (t) => {
  const file = path.join(tempDir(t), 'app.json');
  writeFileSync(file, JSON.stringify(settings({ web: { host: '0.0.0.0' } })));
  const app = runArchivon(t, file);
  assert.equal(await app.ended, 2);
  assert.match(app.err, /web\.host/);
  assert.doesNotMatch(app.err, /\n\s+at /);
});

test('a port in use is reported, and the other parts still run', async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const other = net.createServer().listen(port, '127.0.0.1');
  cleanup(t, () => { other.close(); });
  const file = path.join(dir, 'app.json');
  writeFileSync(file, JSON.stringify(settings({ web: { port } })));
  const app = runArchivon(t, file);
  await waitFor('the message', () => app.err.includes(`port ${port} is used`));
  await waitFor('the recorder', () => /^recorder: running/m.test(app.out));
  await press('break', app.child.pid);
  assert.equal(await app.ended, 0);
});
