// The Live screen in Chrome with all parts of Archivon running and really recording. npm run test:browsers
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { installed, openBrowser } from './browser.mjs';
import { ADMIN, camera, cleanup, freeUdpPort, makeVideo, send, startArchivon, tempDir, waitFor } from './helpers.js';
import { rtspCamera, webCamera } from './made-up-cameras.js';

const id = (n) => `0000000${n}-0000-4000-8000-000000000000`;
const q = JSON.stringify;
const skip = installed('Chrome') ? false : 'not installed';
const live = { freeMemory: 1, share: 95 };                        // what the computer with the tests has left must not decide here

/** Opens the Live screen with these cameras: {b, page()}. */
async function look(t, url, cameras) {
  const b = await openBrowser('Chrome', (x) => cleanup(t, () => x.close()));
  await b.go(url);
  await b.until('the login', "!!document.querySelector('input[name=username]')");
  await b.evaluate("(localStorage.setItem('language', 'en'), 1)");
  const post = (where, body) => b.evaluate(`fetch('api/${where}', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: ${q(q(body))} }).then((r) => r.status)`);
  assert.equal(await post('sign-in', ADMIN), 200);
  assert.equal(await post('live/layouts/last', { kind: '4', boxes: cameras, layout: null }), 200);
  await b.go(`${url}live`);
  const page = () => b.evaluate("Object.fromEntries([...document.querySelectorAll('.box[data-camera]')].map((x) => [Number(x.dataset.camera.slice(0, 8)), { live: x.querySelector('video').readyState >= 2 && !x.querySelector('.mid'), text: x.innerText, late: x.querySelector('.late')?.innerText ?? null }]))");
  return { b, page };
}

test('a new file every minute is not seen in the picture', { skip }, async (t) => {
  const dir = tempDir(t);
  const video = await makeVideo(tempDir(t));
  const [port, rtsp] = [await freeUdpPort(), await rtspCamera(t, video)];
  send(t, video, { address: '127.0.0.1', port });
  const app = await startArchivon(t, dir, [camera(port, { id: id(1), slug: 'gate', name: 'gate' }), { id: id(2), slug: 'yard', name: 'yard', enabled: true, preset: 'lan', protocol: 'rtsp', url: rtsp.url, transport: 'tcp' }], { live });
  const { b, page } = await look(t, app.url, [id(1), id(2)]);
  await waitFor('both', async () => { const p = await page(); return p[1]?.live && p[2]?.live; }, 40_000);
  await new Promise((resolve) => { setTimeout(resolve, 4_000); });
  await b.evaluate("(() => { window.seen = [...document.querySelectorAll('.box video')].map((v) => ({ v, at: v.currentTime, when: performance.now(), stood: 0, looks: 0, moved: 0, from: v.currentTime, waits: [], src: v.src, texts: [] })); window.began = performance.now(); for (const s of window.seen) s.v.addEventListener('waiting', () => { s.waits.push([((Date.now() % 60000) / 1000).toFixed(2), s.v.currentTime.toFixed(2), s.v.buffered.length ? (s.v.buffered.end(s.v.buffered.length - 1) - s.v.currentTime).toFixed(2) : null]); }); setInterval(() => { for (const s of window.seen) { s.looks += 1; if (s.v.currentTime !== s.at) { s.moved += 1; s.at = s.v.currentTime; s.when = performance.now(); } s.stood = Math.max(s.stood, performance.now() - s.when); const x = s.v.closest('.box').querySelector('.mid, .late'); if (x) s.texts.push(x.innerText); } }, 50); })()");
  // Until a few seconds after the next full minute.
  await new Promise((resolve) => { setTimeout(resolve, 60_000 - (Date.now() % 60_000) + 6_000); });
  const seen = await b.evaluate('window.seen.map((s) => ({ stood: Math.round(s.stood), looks: s.looks, moved: s.moved, played: Number((s.v.currentTime - s.from).toFixed(2)), passed: Number(((performance.now() - window.began) / 1000).toFixed(2)), waits: s.waits, same: s.v.src === s.src, texts: s.texts }))');
  t.diagnostic(q(seen));
  for (const s of seen) { assert.ok(s.same && s.stood < 1_500 && s.looks > s.passed * 10 && Math.abs(s.played - s.passed) < 2, q(s)); assert.deepEqual(s.texts, []); }
  assert.deepEqual(b.problems(), []);
});

test('pieces show their delay, H.265 plays or is explained, and everything comes back when the web part is ended', { skip }, async (t) => {
  const dir = tempDir(t);
  const video = await makeVideo(tempDir(t));
  const heavy = path.join(tempDir(t), 'h265.ts');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', '20', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'keyint=25:min-keyint=25:log-level=error', '-pix_fmt', 'yuv420p', heavy], { windowsHide: true });
  const [port, other, hls] = [await freeUdpPort(), await freeUdpPort(), await webCamera(t, video, { hls: true, hlsS: 6 })];
  send(t, video, { address: '127.0.0.1', port });
  send(t, heavy, { address: '127.0.0.1', port: other });
  const app = await startArchivon(t, dir, [camera(port, { id: id(1), slug: 'gate', name: 'gate' }), { id: id(2), slug: 'roof', name: 'roof', enabled: true, preset: 'lan', protocol: 'hls', url: hls.playlistUrl }, camera(other, { id: id(3), slug: 'heavy', name: 'heavy' })], { live });
  const { b, page } = await look(t, app.url, [id(1), id(2), id(3)]);
  const all = async () => { const p = await page(); return p[1]?.live && p[2]?.live && (p[3]?.live || p[3]?.text.includes('H.265')) ? p : null; };
  const first = await waitFor('all three', all, 60_000).catch(async (e) => { throw new Error(`${e.message} ${q(await page())} ${q(b.problems())}`, { cause: e }); });
  t.diagnostic(`H.265 ${first[3].live ? 'plays here' : 'is explained'}`);
  const strips = [];
  await waitFor('the delay of the pieces', async () => { strips.push((await page())[2].late); return strips.filter(Boolean).length > 40; }, 40_000);
  t.diagnostic(`pieces of 6 s: ${q([...new Set(strips)])}`);
  for (const s of strips.filter(Boolean)) { const n = Number(s.match(/about (\d+) seconds ago/)?.[1]); assert.ok(n >= 5 && n <= 20, s); }
  assert.equal((await page())[1].late, null);
  assert.deepEqual(b.problems(), []);
  process.kill(app.part(await app.health(), 'web').pid, 'SIGKILL');
  await b.until('the text about the connection', "!!document.querySelector('.live > .notice.bad')", 10_000);
  await waitFor('all three again', async () => (await b.evaluate("!document.querySelector('.live > .notice.bad')")) && all(), 60_000).catch(async (e) => { throw new Error(`${e.message} ${q(await page())}`, { cause: e }); });
});
