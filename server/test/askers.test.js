// Cameras that are asked for their stream: RTSP, HTTP, HLS and RTMP, with real FFmpeg.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { findFfmpeg } from '../src/recorder/ffmpeg.js';
import { Recorder } from '../src/recorder/recorder.js';
import { tryCamera } from '../src/recorder/try.js';
import { originOf } from '../src/shared/camera-address.js';
import { parseConfig } from '../src/shared/config.js';
import { Secrets } from '../src/shared/secrets.js';
import { FFMPEG, cleanup, isAlive, pictures, recordings, settings, tempDir, waitFor } from './helpers.js';
import { certificate, rtmpCamera, rtspCamera, webCamera } from './made-up-cameras.js';

const run = promisify(execFile);
const CAUSE_MS = 2500;
const CAMERA = { segmentS: 10, retryMs: [300, 600, 1200, 2400], slowRetryMs: 1500, causeMs: { login: CAUSE_MS, codec: CAUSE_MS, 'camera-full': CAUSE_MS, 'not-found': CAUSE_MS, certificate: CAUSE_MS } };
const RECORDER = { sourcesMs: 150, checkMs: 300, diskMs: 300, ffmpegMs: 500 };
const PASSWORD = 'p@s:/#% \'"&שלום'; // clean-ok: made-up, with every sign that could break an address
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A video in which no two pictures of 20 seconds are equal, with sound. */
async function makeFilm(dir, name = 'film.ts', codec = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-x264-params', 'scenecut=0']) {
  const file = path.join(dir, name);
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=440:sample_rate=8000', '-t', '20', ...codec, '-c:a', 'aac', '-ar', '44100', '-f', 'mpegts', file], { windowsHide: true });
  return file;
}
const prints = async (file, more = []) => (await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', ...more, '-f', 'framemd5', '-'], { windowsHide: true, maxBuffer: 1 << 24 })).stdout.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').at(-1).trim());

let count = 0;
const asked = (protocol, url, over = {}) => ({ id: `00000000-0000-4000-9000-${String(count += 1).padStart(12, '0')}`, slug: `${protocol}-${count}`, name: `${protocol} ${count}`, protocol, url, ...over });

describe('cameras that are asked', { concurrency: 5 }, () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  let film;
  let pictureAt;
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => { film = await makeFilm(tempDir(suite)); pictureAt = new Map((await prints(film)).map((p, i) => [p, i / 25])); });

  async function create(t, sources, passwords = {}) {
    const dir = tempDir(t);
    const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
    const c = { dir, lines: [], files: [], secrets: new Secrets(dir) };
    const write = (part, level) => (a, b) => c.lines.push({ part, level, at: Date.now(), msg: b ?? (a instanceof Error ? a.message : a), ...(b && !(a instanceof Error) ? a : {}) });
    const log = (part) => ({ info: write(part, 'info'), warn: write(part, 'warn'), error: write(part, 'error') });
    c.save = (list) => writeFileSync(path.join(dir, 'sources.json'), JSON.stringify(list));
    c.password = (s, password) => c.secrets.change({ [s.id]: { origin: originOf(s.url), password } });
    c.save(sources);
    for (const s of sources) if (passwords[s.id] !== undefined) await c.password(s, passwords[s.id]);
    const r = new Recorder({ config, log: log('recorder'), openLog: async (n) => ({ log: log(n), close() {} }), timing: RECORDER, cameraTiming: CAMERA });
    r.on('file', (f) => c.files.push(f));
    cleanup(t, () => r.stop());
    await r.start();
    c.recorder = r; c.work = config.recorder.workDir;
    c.get = (s) => r.status().cameras.find((x) => x.id === s.id);
    c.until = (s, what, check, ms) => waitFor(`${s.slug}: ${what}`, () => { const x = c.get(s); return x && check(x) && x; }, ms).catch((e) => { throw new Error(`${e.message}; ${JSON.stringify(c.get(s))}\n${c.lines.slice(-15).map((l) => `${l.part} ${l.msg}`).join('\n')}`); });
    c.recording = (s) => c.until(s, 'recording', (x) => x.pid && x.lastDataMs !== null && x.lastDataMs < 6000, 30_000);
    c.filesOf = (s) => c.files.filter((f) => f.slug === s.slug);
    return c;
  }

  /** How much later than reality the pictures of a file are entered, in seconds. The film repeats every 20 seconds. */
  async function lateness(file, t0) {
    const [first] = await prints(file.file, ['-frames:v', '1']);
    assert.ok(pictureAt.has(first), 'the first picture is whole');
    const late = ((file.startMs - t0) / 1000 - pictureAt.get(first)) % 20;
    return late > 15 ? late - 20 : late < -5 ? late + 20 : late;
  }

  test('each type is recorded completely, with sound and the right time', async (t) => {
    const login = { user: 'cam-1', password: PASSWORD };
    const [rtsp, web, rtmp] = await Promise.all([rtspCamera(t, film, { ...login, sound: 'pcm_mulaw' }), webCamera(t, film, { ...login, hls: true }), rtmpCamera(t, film)]);
    const list = { tcp: asked('rtsp', rtsp.url, { audio: true, user: login.user }), udp: asked('rtsp', `${rtsp.url}?udp`, { transport: 'udp', user: login.user }), http: asked('http', web.url, { user: login.user }), hls: asked('hls', web.playlistUrl, { user: login.user }), rtmp: asked('rtmp', rtmp.url) };
    const all = Object.values(list);
    const c = await create(t, all, Object.fromEntries(all.filter((s) => s.user).map((s) => [s.id, PASSWORD])));
    // While they record, the password is in no command line.
    await Promise.all(all.map((s) => c.recording(s)));
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe'" | Where-Object { $_.ProcessId -in ${all.map((s) => c.get(s).pid).join(',')} } | ForEach-Object { $_.CommandLine }`], { windowsHide: true });
    assert.equal(stdout.trim().split(/\r?\n/).length, 5);
    assert.ok(!stdout.includes('127.0.0.1') && !stdout.includes(login.user) && !stdout.includes(encodeURIComponent(PASSWORD)));

    await Promise.all(all.map((s) => waitFor(`four files of ${s.slug}`, () => c.filesOf(s).length >= 4, 70_000)));
    for (const s of all) assert.equal(c.get(s).state, 'healthy', s.slug);
    for (const s of all) assert.equal(c.get(s).restarts, 0, s.slug);
    assert.ok(rtsp.transports.includes('tcp') && rtsp.transports.includes('udp'), 'both ways were used');
    await c.recorder.stop();
    const late = {};
    for (const [kind, s] of Object.entries(list)) {
      const files = c.filesOf(s);
      assert.deepEqual(recordings(path.join(c.work, s.slug)), files.map((f) => f.file), 'every file is reported once');
      const seen = [];
      for (const [i, f] of files.entries()) {
        const seconds = await pictures(f.file) / 25;
        assert.ok(Math.abs(seconds - (f.endMs - f.startMs) / 1000) < (i === 0 ? 1 : 0.3), `${s.slug} ${i}: ${seconds} s of pictures, reported ${(f.endMs - f.startMs) / 1000} s`);
        if (i) assert.ok(Math.abs(f.startMs - files[i - 1].endMs) < 1000, `${s.slug}: gap of ${f.startMs - files[i - 1].endMs} ms`);
        seen.push(...await prints(f.file));
      }
      // Every picture follows the one before it, over all files.
      const jumps = seen.map((p) => Math.round(pictureAt.get(p) * 25)).filter((n, i, a) => i && (n - a[i - 1] + 500) % 500 !== 1);
      assert.deepEqual(jumps, [], `${s.slug} lacks pictures`);
      const t0 = { tcp: rtsp, udp: rtsp, http: { t0: web.streamT0 }, hls: { t0: web.hlsT0 }, rtmp }[kind].t0;
      late[kind] = [await lateness(files[1], t0), await lateness(files[3], t0)].map((x) => Math.round(x * 10) / 10);
    }
    t.diagnostic(`recorded later than reality, in seconds: ${JSON.stringify(late)}`);
    for (const kind of ['tcp', 'udp', 'http', 'rtmp']) assert.ok(late[kind].every((x) => Math.abs(x) < 1.5), JSON.stringify(late));
    assert.ok(late.hls.every((x) => x > 0 && x < 9), JSON.stringify(late));
    const sound = await run('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', c.filesOf(list.tcp)[1].file], { windowsHide: true });
    assert.match(sound.stdout, /aac/);
    const everything = JSON.stringify(c.lines);
    for (const word of [PASSWORD, encodeURIComponent(PASSWORD), 'שלום', Buffer.from(`${login.user}:${PASSWORD}`).toString('base64')]) assert.ok(!everything.includes(word), 'the password is in no log');
  });

  test('a camera that goes away, falls silent, or sends rubbish is left in time and comes back by itself', async (t) => {
    const [rtsp, web, rtmp] = await Promise.all([rtspCamera(t, film), webCamera(t, film), rtmpCamera(t, film)]);
    const [a, b, d] = [asked('rtsp', rtsp.url), asked('http', web.url), asked('rtmp', rtmp.url)];
    const c = await create(t, [a, b, d]);
    const pids = (await Promise.all([a, b, d].map((s) => c.recording(s)))).map((x) => x.pid);
    await Promise.all([rtsp.away(), web.away(), rtmp.away()]);
    await Promise.all([a, b, d].map((s) => c.until(s, 'offline', (x) => x.state === 'offline' && x.restarts >= 2, 40_000)));
    for (const pid of pids) assert.ok(!isAlive(pid));
    // The server is back, but says nothing at first.
    rtsp.mode = 'silent'; web.mode = 'silent';
    await Promise.all([rtsp.back(), web.back()]); rtmp.back();
    await c.recording(d);
    await Promise.all([a, b].map((s) => { const { restarts } = c.get(s); return c.until(s, 'to give up', (x) => x.restarts > restarts + 1, 40_000); }));
    web.mode = 'rubbish'; web.drop();
    const { restarts } = c.get(b);
    await c.until(b, 'to leave the rubbish', (x) => x.restarts > restarts, 45_000);
    rtsp.mode = 'ok'; web.mode = 'ok'; web.drop(); rtsp.drop();
    await Promise.all([a, b].map((s) => c.recording(s)));
    // The connection stays open, but no pictures come any more.
    const before = [c.get(a).pid, c.get(b).pid];
    rtsp.mode = 'stall'; web.mode = 'stall';
    await Promise.all([a, b].map((s, i) => c.until(s, 'a new try', (x) => x.pid !== before[i], 30_000)));
    for (const pid of before) assert.ok(!isAlive(pid));
  });

  test('what the camera answers is named, and it is asked only seldom', async (t) => {
    const login = { user: 'cam', password: PASSWORD };
    const [locked, full, lost, web, gone, busy] = await Promise.all([rtspCamera(t, film, login), rtspCamera(t, film), rtspCamera(t, film), webCamera(t, film, login), webCamera(t, film), webCamera(t, film)]);
    full.mode = '453 Not Enough Bandwidth'; lost.mode = '404 Not Found'; gone.mode = 404; busy.mode = 503;
    const s = { locked: asked('rtsp', locked.url, { user: 'cam' }), full: asked('rtsp', full.url), lost: asked('rtsp', lost.url), web: asked('http', web.url, { user: 'cam' }), gone: asked('http', gone.url), busy: asked('http', busy.url), none: asked('rtsp', `${locked.url}/2`, { user: 'cam' }) };
    const c = await create(t, Object.values(s), { [s.locked.id]: 'wrong', [s.web.id]: 'wrong' });
    for (const [k, cause] of Object.entries({ locked: 'login', web: 'login', full: 'camera-full', lost: 'not-found', gone: 'not-found', busy: 'camera-full', none: 'password-missing' })) {
      const x = await c.until(s[k], cause, (y) => y.cause === cause);
      assert.equal(x.state, 'offline', k);
    }
    await wait(CAUSE_MS * 3);
    assert.ok(locked.refused >= 2 && locked.refused <= 5, `a wrong password was tried ${locked.refused} times`);
    // The right password counts at once, also for the camera that had none.
    const at = Date.now();
    await c.password(s.locked, PASSWORD); await c.password(s.none, PASSWORD);
    await Promise.all([c.recording(s.locked), c.recording(s.none)]);
    assert.ok(Date.now() - at < 12_000);
    assert.equal(c.get(s.locked).cause, null);
    // Another camera is not disturbed by a new password.
    const { pid } = c.get(s.locked);
    await c.password(s.none, 'wrong');
    await c.until(s.none, 'the wrong one', (x) => x.cause === 'login');
    assert.equal(c.get(s.locked).pid, pid);
  });

  test('a password is never sent to another computer', async (t) => {
    const [own, foreign] = await Promise.all([webCamera(t, film, { user: 'cam', password: PASSWORD }), webCamera(t, film, { user: 'cam', password: 'other' })]); // clean-ok: made-up
    const s = asked('http', own.url, { user: 'cam' });
    const c = await create(t, [s], { [s.id]: PASSWORD });
    await c.recording(s);
    c.save([{ ...s, url: foreign.url }]);
    await c.until(s, 'the missing password', (x) => x.cause === 'password-missing');
    assert.equal(foreign.asked, 0);
    own.forwardTo = foreign.url;
    c.save([s]);
    await waitFor('the foreign computer to be asked', () => foreign.asked > 0);
    await wait(1000);
    assert.equal(foreign.refused, 0, 'not even when the camera itself points to another computer');
  });

  test('video that browsers can not play is refused, and a playlist opens no file of this computer', async (t) => {
    const dir = tempDir(t);
    const old = await makeFilm(dir, 'old.ts', ['-c:v', 'mpeg2video', '-g', '25']);
    const [web, list] = await Promise.all([webCamera(t, old), webCamera(t, film)]);
    const local = path.join(dir, 'local.ts').replaceAll('\\', '/');
    writeFileSync(local, readFileSync(film));
    const entries = [`file:///${local}`, local, `file:${local}`, 'pipe:0', `concat:${local}`, `async:file:${local}`, `data:video/mp2t;base64,${readFileSync(film).subarray(0, 188 * 100).toString('base64')}`];
    const playlists = entries.map((e) => `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\n${e}\n#EXTINF:2.0,\n${e}\n`);
    for (const p of [...playlists, `ffconcat version 1.0\nfile '${local}'\n`]) {
      list.playlist = p;
      const r = await tryCamera(FFMPEG, { ...asked('hls', list.playlistUrl), preset: 'lan' }, { studyS: 2, limitMs: 6000 });
      assert.equal(r.ok, false, p.slice(0, 160));
    }
    const s = asked('http', web.url);
    const c = await create(t, [s]);
    await c.until(s, 'the codec', (x) => x.cause === 'codec');
    await wait(1000);
    assert.deepEqual(c.files, [], 'nothing of it is kept');
    assert.deepEqual(await tryCamera(FFMPEG, { ...s, preset: 'lan' }), { ok: false, cause: 'codec', codec: 'mpeg2video' });
  });

  // The FFmpeg that comes with Archivon uses the authorities of Windows itself, where the test must not add one. So here
  // even the "good" one is refused. That a trusted one is accepted was tried by hand with a public website.
  test('a certificate is checked, unless this camera is allowed to have any', async (t) => {
    const dir = tempDir(t);
    const ca = certificate({ ca: true });
    const authorities = path.join(dir, 'רשימה של', 'ca.pem');
    mkdirSync(path.dirname(authorities));
    writeFileSync(authorities, ca.cert);
    const kinds = { good: certificate({ by: ca }), own: certificate(), other: { ...certificate({ by: ca, host: 'other.test' }), host: 'localhost' }, old: certificate({ by: ca, days: [-30, -1] }) };
    const cameras = Object.fromEntries(await Promise.all(Object.entries(kinds).map(async ([k, tls]) => [k, await webCamera(t, film, { tls, hls: true })])));
    const ask = (protocol, url, anyCertificate) => tryCamera(FFMPEG, { ...asked(protocol, url), preset: 'lan', anyCertificate }, { authorities, seconds: 1 });
    const results = await Promise.all(Object.entries(cameras).map(async ([k, x]) => [k, ...await Promise.all([ask('http', x.url, false), ask('hls', x.playlistUrl, false), ask('http', x.url, true)])]));
    for (const [k, http, hls, any] of results) {
      assert.deepEqual([http.ok, hls.ok, any.ok], [false, false, true], k);
      assert.deepEqual([http.cause, hls.cause], ['certificate', 'certificate'], k);
    }
    // A good playlist whose pieces are on a computer with a bad certificate
    cameras.good.playlist = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n${[0, 1, 2].map(() => `#EXTINF:2.0,\n${cameras.own.url}\n`).join('')}`;
    const mixed = await tryCamera(FFMPEG, { ...asked('hls', cameras.good.playlistUrl), preset: 'lan', anyCertificate: false }, { authorities, studyS: 3, seconds: 1, limitMs: 8000 });
    t.diagnostic(`pieces of a playlist on a computer with a bad certificate: ${mixed.ok ? 'accepted' : 'refused'}`);
  });

  test('FFmpeg says which types it can receive', async () => {
    const { types } = await findFfmpeg(null);
    assert.deepEqual(types, ['udp-multicast', 'udp-unicast', 'rtsp', 'http', 'hls', 'rtmp']);
  });
});
