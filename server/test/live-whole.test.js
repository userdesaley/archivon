// Live view with all parts of Archivon running, and with cameras of several types.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ADMIN, camera, freeUdpPort, makeVideo, send, startArchivon, tempDir, waitFor } from './helpers.js';
import { watch } from './live-viewer.js';
import { rtspCamera, webCamera } from './made-up-cameras.js';

const id = (n) => `0000000${n}-0000-4000-8000-000000000000`;
const asked = (n, slug, over) => ({ id: id(n), slug, name: slug, enabled: true, preset: 'lan', ...over });

test('cameras that send, that are asked and that send in pieces are all shown, each with its own delay', async (t) => {
  const dir = tempDir(t);
  const video = await makeVideo(tempDir(t));
  const [port, rtsp, hls] = [await freeUdpPort(), ...await Promise.all([rtspCamera(t, video), webCamera(t, video, { hls: true, hlsS: 4, user: 'dana', password: 'made-up-for-tests' })])]; // clean-ok: only for tests
  send(t, video, { address: '127.0.0.1', port });
  const plain = camera(port, { id: id(1), slug: 'gate', name: 'gate' });
  // What the memory of the computer with the tests has left must not decide here.
  const app = await startArchivon(t, dir, [plain, asked(2, 'yard', { protocol: 'rtsp', url: rtsp.url, transport: 'tcp' })], { live: { freeMemory: 1, share: 95 } });
  const v = await watch(t, app.url, ADMIN);
  const post = async (where, body) => { const r = await fetch(`${app.url}api/${where}`, { method: 'POST', headers: { cookie: v.cookie, 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify(body) }); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
  const { version } = await (await fetch(`${app.url}api/sources`, { headers: { cookie: v.cookie } })).json();
  const roof = await post('sources/save', { version, password: 'made-up-for-tests', camera: { slug: 'roof', name: 'roof', enabled: true, groups: [], preset: 'lan', protocol: 'hls', url: hls.playlistUrl, user: 'dana' } }); // clean-ok: only for tests
  await waitFor('all cameras in the list', () => v.cameras.length === 3, 30_000);
  assert.deepEqual(v.cameras.map((c) => [c.name, c.pieces]).sort(), [['gate', false], ['roof', true], ['yard', false]]);
  await v.wish([id(1), id(2), roof.id]);
  await waitFor('all three', () => v.open.size === 3, 40_000);
  const lateNow = (which) => { const { stream } = v.open.get(which); const zero = v.news.findLast((n) => n.type === 'beat')?.zeros[stream]; const s = v.streams.get(stream); return zero === undefined ? null : { zero, late: Date.now() - zero - s.time / 90 }; };
  for (const x of [id(1), id(2)]) { const { late } = await waitFor('a delay', () => lateNow(x)); assert.ok(late > -100 && late < 1_500, `${late} ms`); }
  // The list of this camera says when its pieces were made. Its film began at a moment that we know.
  await new Promise((resolve) => { setTimeout(resolve, 14_000); });
  const lates = [];
  await waitFor('a whole piece', () => { lates.push(lateNow(roof.id).late); return lates.length > 100; }, 20_000);
  const [least, most] = [Math.min(...lates), Math.max(...lates)];
  t.diagnostic(`a camera with pieces of 4 s: its newest picture is ${Math.round(least)} to ${Math.round(most)} ms old`);
  assert.ok(least > 0 && least < 4_500 && most > 3_500 && most < 9_500);
  const work = path.join(dir, 'work');
  assert.ok(readdirSync(work).length >= 3);
  // The web part is ended by force: recording goes on, and the window can come back.
  const before = (await app.health()).recording.cameras.map((c) => c.pid);
  process.kill(app.part(await app.health(), 'web').pid, 'SIGKILL');
  await waitFor('the window to notice', () => v.ended, 10_000);
  await waitFor('the web part again', async () => (await app.health())?.status === 'ok', 30_000);
  const again = await watch(t, app.url, v.cookie);
  await waitFor('the cameras', () => again.cameras.length === 3, 20_000);
  await again.wish([id(1)]);
  await waitFor('a picture', () => again.alive().length === 1, 20_000);
  assert.deepEqual((await app.health()).recording.cameras.map((c) => c.pid), before, 'recording did not notice');
});
