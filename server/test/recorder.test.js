import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { findFfmpeg } from '../src/recorder/ffmpeg.js';
import { Recorder } from '../src/recorder/recorder.js';
import { parseConfig } from '../src/shared/config.js';
import { camera, cleanup, freeUdpPort, freeze, isAlive, makeVideo, pictures, recordings, send, settings, tempDir, waitFor } from './helpers.js';

// Files of 10 seconds and short waits, so that the tests need seconds instead of minutes.
const CAMERA = { segmentS: 10, retryMs: [300, 600, 1200, 2400], slowRetryMs: 1500 };
const RECORDER = { sourcesMs: 150, checkMs: 300, diskMs: 300, ffmpegMs: 500 };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function create(t, sources, { recorder = {}, freeBytes, wallClock, keyframeEvery, before } = {}) {
  const dir = tempDir(t);
  const video = await makeVideo(dir, { keyframeEvery });
  const config = parseConfig(JSON.stringify({ ...settings(), recorder }), path.join(dir, 'app.json'));
  const lines = [];
  const write = (part, level) => (a, b) => lines.push({ part, level, msg: b ?? (a instanceof Error ? a.message : a), ...(b && !(a instanceof Error) ? a : {}) });
  const log = (part) => ({ info: write(part, 'info'), warn: write(part, 'warn'), error: write(part, 'error') });
  const c = { dir, video, config, lines, files: [], work: config.recorder.workDir };
  c.save = (list) => writeFileSync(path.join(dir, 'sources.json'), typeof list === 'string' ? list : JSON.stringify(list));
  if (sources) c.save(sources);
  before?.(c);
  const r = new Recorder({ config, log: log('recorder'), openLog: async (n) => ({ log: log(n), close() {} }), timing: RECORDER, cameraTiming: CAMERA, freeBytes, wallClock });
  r.on('file', (f) => c.files.push(f));
  cleanup(t, () => r.stop());
  await r.start();
  c.recorder = r;
  c.get = (slug) => r.status().cameras.find((x) => x.slug === slug);
  c.until = (slug, check, ms) => waitFor(`${slug}: ${check}`, () => { const s = c.get(slug); return s && check(s) && s; }, ms);
  c.recording = (slug) => c.until(slug, (s) => s.pid && s.lastDataMs !== null && s.lastDataMs < 2500);
  c.filesOf = (slug) => c.files.filter((f) => f.slug === slug);
  return c;
}

describe('recorder with real FFmpeg', { concurrency: 6 }, () => {
  test('multicast and unicast cameras are recorded completely, and a silent one does not disturb them', async (t) => {
    const multi = camera(await freeUdpPort(), { protocol: 'udp-multicast', address: '233.252.0.44', networkCard: '127.0.0.1' });
    const uni = camera(await freeUdpPort());
    const never = camera(await freeUdpPort());
    const c = await create(t, [multi, uni, never], { recorder: { workDir: 'work 100% שלי' } });
    send(t, c.video, multi); send(t, c.video, uni);
    await Promise.all([multi, uni].map((s) => waitFor('three files', () => c.filesOf(s.slug).length >= 3, 60_000)));
    assert.equal(c.get(never.slug).state, 'offline');
    assert.ok(c.get(never.slug).restarts >= 2);
    assert.equal(c.get(multi.slug).state, 'healthy');
    assert.equal(c.get(uni.slug).restarts, 0);
    assert.ok(Math.abs(c.get(uni.slug).fps - 25) < 5, `${c.get(uni.slug).fps} pictures per second`);
    await c.recorder.stop();
    for (const s of [multi, uni]) {
      const files = c.filesOf(s.slug);
      assert.deepEqual(recordings(path.join(c.work, s.slug)), files.map((f) => f.file), 'every file is reported once');
      for (const [i, f] of files.entries()) {
        const seconds = await pictures(f.file) / 25;
        const told = (f.endMs - f.startMs) / 1000;
        // The start of the first file is an estimate. The indexer measures the real length later.
        assert.ok(Math.abs(seconds - told) < (i === 0 ? 1 : 0.3), `${path.basename(f.file)}: ${seconds} s of pictures, reported ${told} s`);
        assert.equal(f.cutOff, false);
        if (i === 0) {
          // The second file is created at the moment the first one ends, which tells when the first really began.
          const began = statSync(files[1].file).birthtimeMs - seconds * 1000;
          assert.ok(Math.abs(f.startMs - began) < 1000, `start is wrong by ${f.startMs - began} ms`);
          assert.ok(statSync(f.file).birthtimeMs - began > 1500, 'the name alone would be too late');
        } else {
          // The first message of a run can be late on a busy computer, so less than a second is fine.
          assert.ok(Math.abs(f.startMs - files[i - 1].endMs) < 1000, `gap of ${f.startMs - files[i - 1].endMs} ms`);
          assert.ok(Number(path.basename(f.file).slice(13, 15)) % 10 <= 2, `${path.basename(f.file)} is not cut on the clock`);
        }
      }
    }
    assert.equal(existsSync(path.join(c.work, never.slug)) ? readdirSync(path.join(c.work, never.slug)).length : 0, 0, 'no empty folders are left');
  });

  test('a camera that goes silent is offline, is tried more and more slowly, and returns', async (t) => {
    const s = camera(await freeUdpPort());
    const c = await create(t, [s]);
    const stop = send(t, c.video, s);
    await c.recording(s.slug);
    await wait(2000);
    await stop();
    await c.until(s.slug, (x) => x.state === 'offline', 12_000);
    await c.until(s.slug, (x) => x.restarts >= 4, 45_000);
    const waits = c.lines.filter((l) => l.waitMs).map((l) => l.waitMs);
    for (const [i, base] of [300, 600, 1200].entries()) assert.ok(waits[i] >= base * 0.8 && waits[i] <= base * 1.2, `${waits}`);
    send(t, c.video, s);
    const back = await c.recording(s.slug);
    assert.equal(back.state, 'degraded', 'good data must last a minute first, and this is not "unstable"');
    assert.equal(c.files[0].cutOff, false);
    const [seen, reported] = [await pictures(c.files[0].file) / 25, (c.files[0].endMs - c.files[0].startMs) / 1000];
    assert.ok(Math.abs(seen - reported) < 0.3, `${seen} s of pictures, reported ${reported} s`);
  });

  test('FFmpeg is killed: almost nothing is lost, and the file is reported as cut off', async (t) => {
    const s = camera(await freeUdpPort());
    const c = await create(t, [s]);
    send(t, c.video, s);
    await waitFor('a finished file', () => c.files.length >= 1, 40_000);
    await wait(4000);
    const killed = Date.now();
    process.kill(c.get(s.slug).pid, 'SIGKILL');
    const cut = await waitFor('the report', () => c.files.find((f) => f.cutOff));
    const began = c.files[0].endMs;
    const saved = await pictures(cut.file) / 25;
    assert.ok((killed - began) / 1000 - saved < 1, `lost ${(killed - began) / 1000 - saved} s`);
    assert.ok(Math.abs(cut.startMs - began) < 300);
    await c.until(s.slug, (x) => x.restarts === 1 && x.pid);
    await c.recording(s.slug);
  });

  test('a frozen FFmpeg is noticed and ended', async (t) => {
    const s = camera(await freeUdpPort());
    const c = await create(t, [s]);
    send(t, c.video, s);
    const { pid } = await c.recording(s.slug);
    await freeze(pid);
    await c.until(s.slug, (x) => x.pid && x.pid !== pid, 30_000);
    assert.ok(!isAlive(pid));
    assert.ok(c.lines.some((l) => /frozen/.test(l.msg)));
    await c.recording(s.slug);
  });

  test('changing one camera restarts only that one, and a mistake changes nothing', async (t) => {
    const [a, b] = [camera(await freeUdpPort()), camera(await freeUdpPort())];
    const c = await create(t, [a, b]);
    send(t, c.video, a); send(t, c.video, b);
    const [pidA, pidB] = (await Promise.all([a, b].map((s) => c.recording(s.slug)))).map((s) => s.pid);

    c.save([a, { ...b, name: 'New name' }]);
    await c.until(b.slug, (s) => s.name === 'New name' && s.pid && s.pid !== pidB);
    assert.equal(c.get(a.slug).pid, pidA);
    const { pid: newB } = await c.recording(b.slug);

    for (const bad of ['[{', [{ ...a, port: 'x' }, b], [{ ...a, slug: 'moved' }, b]]) {
      c.save(bad);
      await waitFor('the mistake to be noticed', () => c.recorder.status().problems.includes('sources-invalid'));
      assert.deepEqual([c.get(a.slug).pid, c.get(b.slug).pid], [pidA, newB]);
      c.save([a, { ...b, name: 'New name' }]);
      await waitFor('the correction', () => !c.recorder.status().problems.length);
    }
    rmSync(path.join(c.dir, 'sources.json'));
    await waitFor('the loss to be noticed', () => c.recorder.status().problems.includes('sources-missing'));
    assert.deepEqual([c.get(a.slug).pid, c.get(b.slug).pid], [pidA, newB]);

    c.save([a, { ...b, name: 'New name', enabled: false }]);
    await c.until(b.slug, (s) => s.state === 'off');
    await waitFor('FFmpeg to end', () => !isAlive(newB));
    assert.equal(c.get(a.slug).pid, pidA);
  });

  test('after a restart the last good list is used when the camera file has a mistake', async (t) => {
    const s = camera(await freeUdpPort());
    const c = await create(t, '[{', { before: ({ dir }) => { mkdirSync(path.join(dir, 'state')); writeFileSync(path.join(dir, 'state', 'sources.last-good.json'), JSON.stringify([s])); } });
    send(t, c.video, s);
    await c.recording(s.slug);
    await waitFor('the mistake', () => c.recorder.status().problems.includes('sources-invalid'));
  });

  test('a nearly full disk pauses recording, and nothing is deleted', async (t) => {
    const s = camera(await freeUdpPort());
    let free = 50e9;
    const c = await create(t, [s], { freeBytes: async () => free });
    send(t, c.video, s);
    const { pid } = await c.recording(s.slug);
    free = 4.9e9;
    await c.until(s.slug, (x) => x.state === 'paused' && x.cause === 'disk-full');
    assert.ok(!isAlive(pid));
    assert.deepEqual(c.recorder.status().problems, ['disk-full']);
    const kept = recordings(c.work);
    assert.ok(kept.length >= 1 && c.files.every((f) => !f.cutOff));
    free = 5.5e9;
    await wait(1200);
    assert.equal(c.get(s.slug).state, 'paused', 'a little space is not enough to switch on again');
    free = 6.1e9;
    await c.recording(s.slug);
    assert.deepEqual(c.recorder.status().problems, []);
    for (const f of kept) assert.ok(existsSync(f) && await pictures(f) > 0);
  });

  test('when the clock is set back, the cameras start again in new folders', async (t) => {
    const s = camera(await freeUdpPort());
    let shift = 0;
    const c = await create(t, [s], { wallClock: () => Date.now() + shift });
    send(t, c.video, s);
    const { pid } = await c.recording(s.slug);
    shift = -3600_000;
    await c.until(s.slug, (x) => x.pid && x.pid !== pid);
    await c.recording(s.slug);
    assert.equal(readdirSync(path.join(c.work, s.slug)).length, 2);
  });

  test('a busy port and a missing network card are named', async (t) => {
    const busy = camera(await freeUdpPort());
    const noCard = camera(await freeUdpPort(), { protocol: 'udp-multicast', address: '233.252.0.45', networkCard: '192.0.2.77' });
    const other = dgram.createSocket('udp4');
    await new Promise((resolve) => { other.bind({ port: busy.port, address: '127.0.0.1', exclusive: true }, resolve); });
    const c = await create(t, [busy, noCard]);
    await c.until(busy.slug, (s) => s.cause === 'port-in-use');
    await c.until(noCard.slug, (s) => s.cause === 'network-card');
    await new Promise((resolve) => { other.close(resolve); });
    send(t, c.video, busy);
    assert.equal((await c.recording(busy.slug)).cause, null);
  });

  test('a missing FFmpeg is named, and recording starts when it appears', async (t) => {
    const s = camera(await freeUdpPort());
    const folder = tempDir(t);
    const c = await create(t, [s], { recorder: { ffmpegDir: folder } });
    await waitFor('the problem', () => c.recorder.status().problems.includes('ffmpeg-missing'));
    await c.until(s.slug, (x) => x.state === 'unknown');
    await wait(1200);
    assert.equal(c.lines.filter((l) => l.level === 'error').length, 1, 'it is reported once, not at every try');
    send(t, c.video, s);
    const { file } = await findFfmpeg(null);
    // Its libraries first, because without them it can't start.
    for (const f of readdirSync(path.dirname(file)).filter((n) => n.endsWith('.dll'))) copyFileSync(path.join(path.dirname(file), f), path.join(folder, f));
    copyFileSync(file, path.join(folder, 'ffmpeg.exe'));
    await c.recording(s.slug);
    assert.deepEqual(c.recorder.status().problems, []);
  });

  test('a camera with a keyframe only every 10 seconds is recorded too', async (t) => {
    const s = camera(await freeUdpPort());
    const c = await create(t, [s], { keyframeEvery: 250 });
    send(t, c.video, s);
    await wait(1500);
    const file = await waitFor('a file', () => c.files[0], 70_000);
    assert.ok(Math.abs(await pictures(file.file) / 25 - (file.endMs - file.startMs) / 1000) < 0.5);
  });
});
