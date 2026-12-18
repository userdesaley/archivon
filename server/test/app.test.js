import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { MongoClient } from 'mongodb';
import { camera, cleanup, ctrlCWorksHere, freePort, freeUdpPort, isAlive, makeVideo, pictures, press, recordings, runArchivon, send, settings, startArchivon, startDatabase, tempDir, waitFor } from './helpers.js';

// These tests run the real program with its real waiting times.

test('start, recover, refuse a second copy, and stop with Ctrl+C', async (t) => {
  const dir = tempDir(t);
  const app = await startArchivon(t, dir);
  const pids = Object.fromEntries(app.first.parts.map((p) => [p.name, p.pid]));
  assert.deepEqual(Object.keys(pids), ['recorder', 'indexer', 'mover', 'web']);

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
    assert.deepEqual(order, ['web', 'recorder', 'indexer', 'mover'], app.out);
    const logs = path.join(dir, 'logs');
    const text = readdirSync(logs).map((f) => readFileSync(path.join(logs, f), 'utf8')).join('');
    assert.doesNotMatch(text, /did not stop in time|"level":"fatal"/);
  });
});

test('when the supervisor is killed, its workers stop and a new start works', async (t) => {
  const dir = tempDir(t);
  const database = (await startDatabase(t)).uri('app');
  const app = await startArchivon(t, dir, undefined, { database });
  const pids = app.first.parts.map((p) => p.pid);
  app.child.kill('SIGKILL');
  await app.ended;
  await waitFor('the workers to stop', () => !pids.some(isAlive), 5000);
  const again = await startArchivon(t, dir, undefined, { database });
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

test('cameras record in the real program: the recorder is killed, and later Ctrl+C is pressed', async (t) => {
  const dir = tempDir(t);
  const video = await makeVideo(dir);
  const sources = [camera(await freeUdpPort(), { slug: 'gate' }), camera(await freeUdpPort(), { slug: 'gate-north' })];
  for (const s of sources) send(t, video, s);
  const db = await startDatabase(t);
  const root = path.join(dir, 'recordings');
  const locations = [{ id: '00000000-0000-4000-8000-00000000aaaa', name: 'אחסון', root, default: true }];
  const app = await startArchivon(t, dir, sources, { database: db.uri('app'), locations });
  const recording = (not = []) => waitFor('both cameras to record', async () => {
    const list = (await app.health())?.recording.cameras ?? [];
    return list.length === 2 && list.every((c) => c.pid && !not.includes(c.pid) && c.lastDataMs !== null && c.lastDataMs < 2500) && list;
  }, 40_000);
  const first = (await recording()).map((c) => c.pid);
  assert.ok(!JSON.stringify(await app.health()).includes(String(sources[0].port)), 'the page must not tell the address of a camera');

  process.kill(app.part(app.first, 'recorder').pid, 'SIGKILL');
  await waitFor('FFmpeg to end with the recorder', () => !first.some(isAlive), 5000);
  const second = (await recording(first)).map((c) => c.pid);
  assert.equal(app.part(await app.health(), 'web').pid, app.part(app.first, 'web').pid);

  await new Promise((resolve) => { setTimeout(resolve, 3000); });
  const before = app.part(await app.health(), 'recorder').restarts;
  assert.equal(before, 1);
  await press(await ctrlCWorksHere() ? 'c' : 'break', app.child.pid);
  assert.equal(await app.ended, 0, app.err);
  assert.deepEqual(second.filter(isAlive), []);
  const logs = path.join(dir, 'logs');
  const read = (start) => readdirSync(logs).filter((f) => f.startsWith(start)).map((f) => readFileSync(path.join(logs, f), 'utf8')).join('');
  assert.doesNotMatch(read('archivon-source-'), /nobody asked|did not stop in time/);
  assert.deepEqual(readdirSync(logs).filter((f) => f.includes('source')).sort(), ['archivon-source-gate-north.1.log', 'archivon-source-gate.1.log'].sort());
  // Two files were cut off by the kill, and two were finished by the stop. All are entered, and stored now or at the next start.
  const client = new MongoClient(db.uri('app'));
  const entries = await client.db().collection('recordings').find().toArray();
  await client.close();
  const files = [...recordings(path.join(dir, 'work')), ...recordings(root)].sort();
  assert.ok(files.length >= 4, `${files.length} files`);         // more when a minute ended meanwhile
  for (const f of files) assert.ok(await pictures(f) > 0, `${f} can not be read`);
  assert.deepEqual(entries.map((e) => (e.state === 'stored' ? path.join(root, e.relPath) : path.join(dir, 'work', e.origin))).sort(), files);
  assert.ok(entries.every((e) => sources.some((x) => x.id === e.sourceId)));
  assert.ok(entries.filter((e) => e.state === 'stored').length >= 2);
});
