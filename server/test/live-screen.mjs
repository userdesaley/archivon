// The Live screen in Chrome: what is open here and on the server is counted after every change. npm run test:browsers
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { createApp } from '../src/web/app.js';
import { writeFileSync } from 'node:fs';
import { installed, openBrowser } from './browser.mjs';
import { ADMIN, camera, cleanup, settings, startDatabase, tempDir, waitFor } from './helpers.js';
import { recordLate, recordMany, roomy, said } from './live-viewer.js';

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const q = JSON.stringify;
const id = (i) => `000000${String(i).padStart(2, '0')}-0000-4000-8000-000000000000`;
const SHOTS = process.env.SHOTS;                                  // a folder for pictures of the screens

describe('the Live screen in Chrome', { skip: installed('Chrome') ? false : 'not installed' }, () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  const c = { limits: roomy(), errors: [] };
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    const dir = tempDir(suite);
    const video = path.join(dir, 'loud.ts');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', video], { windowsHide: true });
    const even = path.join(dir, 'even.ts');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-vf', 'noise=alls=30:allf=t', '-t', '200', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-b:v', '300k', '-minrate', '300k', '-maxrate', '300k', '-bufsize', '60k', '-nal-hrd', 'cbr', even], { windowsHide: true });
    const db = new Database((await startDatabase(suite)).uri('screen'));
    cleanup(suite, () => db.close());
    const accounts = new Accounts(db, { cost: 4 });
    await accounts.addUser({ ...ADMIN, role: 'administrator' });
    const config = parseConfig(JSON.stringify(settings()), path.join(dir, 'app.json'));
    const slugs = Array.from({ length: 18 }, (_, i) => `cam-${i}`);
    writeFileSync(path.join(dir, 'sources.json'), JSON.stringify(slugs.map((slug, i) => camera(5_000 + i, { id: id(i), slug, name: `Camera ${i}` }))));
    c.film = recordMany(suite, { video, workDir: config.recorder.workDir, slugs: slugs.slice(0, 17) });
    c.slow = recordLate(suite, { ts: even, seconds: 200, workDir: config.recorder.workDir, slug: 'cam-17' });
    c.cameras = slugs.map((slug, i) => said(id(i), { slug, name: `Camera ${i}`, groups: i % 2 ? ['north'] : [], run: i === 17 ? c.slow.run : c.film.run }));
    const log = { error: (e) => c.errors.push(e), warn: (e) => c.errors.push(e), info() {} };
    const app = createApp({ basePath: '/', accounts, db, config, limits: c.limits, log, getState: () => ({ parts: [], reports: { cameras: { at: Date.now(), problems: [], cameras: c.cameras } } }) });
    const server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', (e) => (e ? reject(e) : resolve(s))); });
    cleanup(suite, () => { app.live.stop(); server.closeAllConnections(); server.close(); });
    c.live = app.live;
    c.url = `http://127.0.0.1:${server.address().port}/`;
    c.b = await openBrowser('Chrome', (x) => cleanup(suite, () => x.close()));
    const { b } = c;
    await b.go(c.url);
    await b.until('the login', "!!document.querySelector('input[name=username]')");
    await b.evaluate("(localStorage.setItem('language', 'en'), 1)");
    assert.equal(await b.evaluate(`fetch('api/sign-in', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: ${q(q(ADMIN))} }).then((r) => r.status)`), 200);
  });

  /** What the page shows: {box: camera} and how many players there are. */
  const page = async () => { const p = await look(); assert.equal(p.text.match(/\b(?:live|look|state|player|action|search|error)\.[a-z]\w*/i), null, 'a text is missing'); return p; };
  const look = () => c.b.evaluate(`(() => { const all = [...document.querySelectorAll('.box[data-camera]')]; const v = [...document.querySelectorAll('.box video')];
    return { cameras: all.map((x) => x.dataset.camera), players: v.filter((x) => x.src).length, live: all.filter((x) => { const y = x.querySelector('video'); return y.readyState >= 2 && !x.querySelector('.mid'); }).map((x) => x.dataset.camera).sort(), text: document.querySelector('main')?.innerText ?? '' }; })()`);
  const lively = (n, ms = 20_000) => waitFor(`${n} live pictures`, async () => { const p = await page(); return p.live.length === n && p.players === n && p; }, ms).catch(async (e) => { throw new Error(`${e.message}\n${q(await page())}\n${q(c.live.status())}\n${q(c.b.problems())}`, { cause: e }); });
  const served = (n, what = `${n} pictures from the server`) => waitFor(what, () => { const s = c.live.status(); return s.pictures === n && s.cameras === n && s.files === n && s.viewers === 1; }, 8_000).catch((e) => { throw new Error(`${e.message} ${q(c.live.status())}`, { cause: e }); });
  const press = (text) => c.b.evaluate(`[...((([...document.querySelectorAll('dialog[open]')].at(-1)) ?? document.querySelector('main')).querySelectorAll('button'))].find((x) => x.textContent.trim() === ${q(text)}).click()`);
  const arrange = async (kind, boxes) => { const r = await c.b.evaluate(`fetch('api/live/layouts/last', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: ${q(q({ kind, boxes, layout: null }))} }).then((r) => r.status)`); assert.equal(r, 200); await c.b.go(`${c.url}live`); await c.b.until('the page', "!!document.querySelector('.livebar')"); };
  const sixteen = Array.from({ length: 16 }, (_, i) => id(i));
  const inBoxes = () => c.b.evaluate("Object.fromEntries([...document.querySelectorAll('.box[data-camera]')].map((x) => [x.dataset.box, Number(x.dataset.camera.slice(0, 8))]))");
  const shot = async (name) => { if (SHOTS) await c.b.picture(path.join(SHOTS, `${name}.png`)); };
  // There are no recordings here, which is what Playback finds out.
  const clean = () => { assert.deepEqual(c.b.problems().filter((x) => !x.includes('/api/recordings?')), []); assert.deepEqual(c.errors, []); };

  test('16 pictures, then 4, then 1: exactly what is shown is open, and what stays is not disturbed', async (t) => {
    await arrange('16', sixteen);
    const began = Date.now();
    await lively(16, 40_000);
    t.diagnostic(`16 pictures after ${Date.now() - began} ms`);
    await served(16);
    await shot('live-16');
    await c.b.evaluate(`(() => { window.seen = [...document.querySelectorAll('.box[data-camera="${id(0)}"] video')].map((v) => { const x = { v, src: v.src, breaks: 0, waits: 0, at: v.currentTime }; v.addEventListener('emptied', () => { x.breaks += 1; }); v.addEventListener('waiting', () => { x.waits += 1; }); return x; }); })()`);
    await press('4');
    await wait(300);
    assert.equal((await page()).players, 4, 'here the twelve are closed at once');
    assert.equal(c.live.status().pictures, 4, 'and on the server');
    await wait(1_500);
    const kept = await c.b.evaluate('(() => { const [x] = window.seen; return { same: x.v.isConnected && x.v.src === x.src, breaks: x.breaks, on: x.v.currentTime - x.at }; })()');
    assert.ok(kept.same && kept.breaks === 0 && kept.on > 1.2, q(kept));
    await served(4);
    await press('1');
    await lively(1);
    await served(1);
    assert.deepEqual((await page()).live, [id(0)]);
    await press('9');
    await lively(9);
    await served(9);
    clean();
  });

  test('one large picture: the others close after 5 seconds, and come back', async () => {
    await arrange('4', sixteen);
    await lively(4);
    await c.b.evaluate(`document.querySelector('[data-camera="${id(2)}"]').click()`);
    await press('Enlarge');
    await wait(2_000);
    assert.equal(c.live.status().pictures, 4, 'a short look closes nothing');
    await waitFor('the others to close', () => c.live.status().pictures === 1, 6_000);
    assert.deepEqual((await page()).live.length, 1);
    await press('Make smaller');
    await lively(4);
    await served(4);
    clean();
  });

  test('200 quick changes: only the last one counts, and the memory comes back', async (t) => {
    await arrange('1', sixteen);
    await lively(1);
    await c.b.evaluate('window.gc?.()');
    const memory = () => c.b.evaluate('performance.memory.usedJSHeapSize / 1e6');
    const before = await memory();
    await c.b.evaluate(`(async () => { const all = Object.fromEntries([...document.querySelectorAll('.kinds button')].map((x) => [x.textContent.trim(), x])); for (let i = 0; i < 200; i += 1) { all[['16', '4', '1+5', '9', '1'][i % 5]].click(); await new Promise((r) => setTimeout(r, 60)); } })()`);
    await lively(1);
    await served(1);
    await wait(2_000);
    t.diagnostic(`memory of the page: ${Math.round(before)} MB before, ${Math.round(await memory())} MB after`);
    assert.ok(await memory() < before + 60);
    clean();
  });

  test('a camera that is behind says so, one that stops is not live, and a full server or computer is explained', async () => {
    await arrange('4', [id(17), id(1), id(2), null]);
    await lively(3);
    assert.ok(!(await page()).text.includes('Delayed'));
    c.slow.pause(12_000);
    await waitFor('"Not live"', async () => (await page()).text.includes('Not live'), 12_000);
    await shot('live-still');
    const strip = await waitFor('the strip', async () => (await page()).text.match(/Delayed: about (\d+) seconds ago/)?.[1], 25_000);
    assert.ok(Number(strip) >= 10 && Number(strip) <= 20, strip);
    await shot('live-late');
    c.cameras[2] = { ...c.cameras[2], pieces: true };
    await press('Edit layout');
    await waitFor('the marks in the list', () => c.b.evaluate("[...document.querySelectorAll('.choices .tag')].length === 2"));
    await press('Done');
    c.limits.why = 'network';
    await press('9');
    await arrange('9', sixteen);
    await waitFor('the text about the server', async () => (await page()).text.includes('The server is busy'));
    assert.equal(c.live.status().pictures, 0);
    c.limits.why = null;
    await lively(9);
    // This computer gets too slow: its pictures are reported as lost.
    await c.b.evaluate("(() => { const real = HTMLVideoElement.prototype.getVideoPlaybackQuality; let n = 0; window.fine = () => { HTMLVideoElement.prototype.getVideoPlaybackQuality = real; }; HTMLVideoElement.prototype.getVideoPlaybackQuality = () => ({ droppedVideoFrames: (n += 5), totalVideoFrames: n * 2 }); })()");
    const enough = await waitFor('the text about this computer', async () => (await page()).text.match(/This computer shows (\d+) cameras? smoothly/)?.[1], 15_000);
    assert.ok(Number(enough) < 9);
    await shot('live-enough');
    await waitFor('fewer pictures', () => c.live.status().pictures < 9);
    await c.b.evaluate('window.fine()');
    await wait(1_000);
    await press('Try again');
    await lively(9, 30_000);
    c.cameras[2] = { ...c.cameras[2], pieces: false };
    clean();
  });

  test('a camera that drops out says since when, one that is weak has a mark, and both come back', async () => {
    const before = [...c.cameras];
    await arrange('4', [id(3), id(4), id(5), null]);
    await lively(3);
    c.cameras[3] = { ...before[3], state: 'offline', run: null, lastDataMs: 60_000 };
    c.cameras[4] = { ...before[4], state: 'degraded' };
    c.cameras[5] = { ...before[5], state: 'paused', run: null, lastDataMs: null };
    const box = (i) => c.b.evaluate(`document.querySelector('[data-camera="${id(i)}"]').innerText`);
    await waitFor('the marks', async () => /Offline[^]*stopped at \d\d:\d\d:\d\d/.test(await box(3)) && (await box(4)).includes('Degraded') && (await box(5)).includes('Paused') && (await page()).live.join() === id(4), 15_000).catch(async (e) => { throw new Error(q([await box(3), await box(4), await box(5)]), { cause: e }); });
    assert.deepEqual((await page()).live, [id(4)]);
    await shot('live-offline');
    // Whoever comes only now has no picture at all.
    await c.b.go(`${c.url}live`);
    await waitFor('since when', async () => { await c.b.until('the box', `!!document.querySelector('[data-camera="${id(3)}"]')`); return /Offline[^]*since \d\d:\d\d/.test(await box(3)); }, 10_000).catch(async (e) => { throw new Error(q(await box(3)), { cause: e }); });
    await press('Edit layout');
    await c.b.until('the list', "document.querySelectorAll('.choices button').length === 18");
    assert.ok((await page()).text.match(/Camera 3\n+Offline/));
    c.cameras.splice(0, before.length, ...before);
    await press('Done');
    await lively(3);
    clean();
  });

  test('arranging with mouse and keyboard, saving, and the same places in Hebrew', async () => {
    await arrange('4', [id(0), id(1), null, null]);
    await lively(2);
    const middle = (js) => c.b.evaluate(`(() => { const r = (${js}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const box = (i) => middle(`document.querySelector('[data-box="${i}"]')`);
    await press('Edit layout');
    await c.b.until('the list', "document.querySelectorAll('.choices button').length === 18");
    const entry = (name) => `[...document.querySelectorAll('.choices button')].find((x) => x.querySelector('bdi').textContent === ${q(name)})`;
    await c.b.drag(await middle(entry('Camera 5')), await box(3));
    assert.deepEqual(await inBoxes(), { 0: 0, 1: 1, 3: 5 });
    await c.b.drag(await box(0), await box(1));
    assert.deepEqual(await inBoxes(), { 0: 1, 1: 0, 3: 5 }, 'two boxes changed places');
    await c.b.evaluate("document.querySelector('[data-box=\"2\"]').click()");
    await c.b.until('the search field', "document.activeElement.type === 'search'");
    await c.b.type('era 7');
    await c.b.until('two cameras', "document.querySelectorAll('.choices button').length === 2", 5_000);

    await c.b.evaluate(`${entry('Camera 7')}.focus()`);
    await c.b.evaluate("document.activeElement.click()");
    assert.deepEqual(await inBoxes(), { 0: 1, 1: 0, 2: 7, 3: 5 });
    await c.b.evaluate("document.querySelector('[data-box=\"0\"]').click()");
    await c.b.evaluate("document.querySelector('[data-box=\"0\"]').focus()");
    await c.b.key('ArrowRight'); await c.b.key('ArrowDown', { shift: true });
    assert.deepEqual(await inBoxes(), { 0: 1, 1: 5, 2: 7, 3: 0 });
    await c.b.key('Delete');
    assert.deepEqual(await inBoxes(), { 0: 1, 1: 5, 2: 7 });
    await shot('live-edit');
    await press('Save as');
    await c.b.evaluate("(() => { const i = document.querySelector('dialog[open] input'); i.value = 'Night shift'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await press('Save');
    await c.b.until('it to be saved', "document.querySelector('.livebar select').selectedOptions[0].textContent === 'Night shift'");
    await press('Done');
    await lively(3);
    await wait(800);
    const spots = () => c.b.evaluate("[...document.querySelectorAll('.box[data-camera]')].map((x) => [x.dataset.camera, Math.sign(x.getBoundingClientRect().x + x.offsetWidth / 2 - document.querySelector('.grid').getBoundingClientRect().x - document.querySelector('.grid').offsetWidth / 2)]).sort()");
    const english = await spots();
    await c.b.evaluate("(localStorage.setItem('language', 'he'), 1)");
    await c.b.go(`${c.url}live`);
    await lively(3);
    assert.deepEqual(await inBoxes(), { 0: 1, 1: 5, 2: 7 }, 'the layout opened by itself');
    assert.deepEqual(await spots(), english);
    await shot('live-he');
    await c.b.evaluate("(localStorage.setItem('language', 'en'), 1)");
    clean();
  });

  test('from Playback to Live and back, without touching the layout; sound; phone; leaving closes everything', async () => {
    await arrange('9', sixteen);
    await lively(9);
    await c.b.evaluate(`document.querySelector('[data-camera="${id(4)}"]').click()`);
    await press('Sound on');
    assert.deepEqual(await c.b.evaluate("[...document.querySelectorAll('.box[data-camera]')].filter((x) => !x.querySelector('video').muted).map((x) => x.dataset.camera)"), [id(4)], 'sound from one box only');
    // A hidden browser has no full screen. The same rules on an element that fills the page show whether everything fits.
    await c.b.evaluate("(() => { const s = document.styleSheets[0]; for (const r of [...s.cssRules]) if (r.selectorText?.includes('.wall:fullscreen')) s.insertRule(r.cssText.replaceAll(':fullscreen', '.whole'), s.cssRules.length); s.insertRule('.wall.whole { position: fixed; inset: 0; z-index: 99; }', s.cssRules.length); document.querySelector('.wall').classList.add('whole'); })()");
    const whole = await c.b.evaluate("(() => { const r = document.querySelector('.grid').getBoundingClientRect(); return [r.x, r.y, r.right, r.bottom, innerWidth, innerHeight].map(Math.round); })()");
    assert.ok(whole[0] === 0 && whole[2] === whole[4] && whole[1] >= 0 && whole[3] <= whole[5], q(whole));
    await shot('live-full');
    await c.b.evaluate("document.querySelector('.wall').classList.remove('whole')");
    await press('Recordings');
    await c.b.until('Playback', `location.pathname.endsWith('/playback') && new URLSearchParams(location.search).get('camera') === '${id(4)}'`);
    await waitFor('everything to close', () => { const s = c.live.status(); return s.viewers === 0 && s.pictures === 0; }, 3_000);
    await waitFor('the files too', () => c.live.status().files === 0, 7_000);
    await c.b.until('the button', "!!document.querySelector('.to-live:not(:disabled)')");
    await c.b.evaluate("document.querySelector('.to-live').click()");
    assert.deepEqual((await lively(1)).live, [id(4)]);
    await served(1);
    await shot('live-single');
    await press('Back to the layout');
    await lively(9);
    await c.b.size(390, 844);
    await lively(4);
    await served(4);
    assert.ok(await c.b.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'nothing sticks out on a phone');
    await shot('live-phone');
    await c.b.size(1360, 900);
    await lively(9);
    assert.ok(await c.b.evaluate("document.documentElement.scrollHeight <= innerHeight"), 'nothing scrolls');
    clean();
  });

  test('in the background everything closes after half a minute, and comes back', async () => {
    await arrange('4', sixteen);
    await lively(4);
    const hide = (on) => c.b.evaluate(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${on} }); document.dispatchEvent(new Event('visibilitychange')); })()`);
    await hide(true);
    await wait(25_000);
    assert.equal(c.live.status().pictures, 4);
    await waitFor('all to close', () => c.live.status().pictures === 0, 9_000);
    assert.equal((await page()).players, 0);
    await hide(false);
    await lively(4);
    clean();
  });
});
