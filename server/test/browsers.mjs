// Signs in, searches and plays in real browsers: npm run test:browsers
// The pictures carry their own time, so the test sees whether the shown time is true.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { israel } from '../../ui/src/lib/time.js';
import { Accounts } from '../src/shared/accounts.js';
import { parseConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { createApp } from '../src/web/app.js';
import { HttpsDoor } from '../src/web/https.js';
import { installed, keyOf, openBrowser } from './browser.mjs';
import { camera, cleanup, freePort, settings, startDatabase, tempDir, waitFor } from './helpers.js';
import { FOLDER, greyOf, makeHour } from './made-up-hour.mjs';

const PASSWORD = 'made-up-for-tests'; // clean-ok: only for tests
const T0 = Date.parse('2026-12-17T18:00:00Z');                    // 20:00 in Israel
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Runs in the page: the time in the picture, the time on the screen, and the state of the player. */
const LOOK = `(() => {
  const v = document.querySelector('video'); const c = window.seen ??= Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0, 320, 180);
  const grey = g.getImageData(10, 20, 1, 1).data[0]; const row = g.getImageData(0, 140, 320, 1).data;
  let first = -1, last = -1; for (let x = 0; x < 320; x++) if (row[x * 4] > 235) { if (first < 0) first = x; last = x; }
  return { grey, second: first < 0 ? null : Math.max(0, (first + last + 1 - 5) / 2 / 5), shown: document.querySelector('.caption bdi.mono')?.textContent ?? null, paused: v.paused, ended: v.ended, t: v.currentTime };
})()`;
/** The moment of the picture and the moment on the screen, in minutes after the start. */
function read(look) {
  const minute = Math.round((look.grey - greyOf(0)) / (greyOf(1) - greyOf(0)));
  const [h, m, s] = look.shown.slice(-8).split(':').map(Number);
  return { picture: minute + (look.second ?? 0) / 60, screen: (h - 20) * 60 + m + s / 60, ...look };
}
const same = (r, limitS, what) => assert.ok(Math.abs(r.picture - r.screen) * 60 <= limitS, `${what}: the picture is from minute ${r.picture.toFixed(2)}, the screen says ${r.screen.toFixed(2)}`);

describe('real browsers', () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  const c = { errors: [] };
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    const dir = tempDir(suite);
    const db = new Database((await startDatabase(suite)).uri('browsers'));
    cleanup(suite, () => db.close());
    const network = { host: '127.0.0.1', port: await freePort(), names: ['nvr.localhost'], certificate: 'own' };
    const config = parseConfig(JSON.stringify(settings({ web: { network } })), path.join(dir, 'app.json'));
    const root = path.join(dir, 'recordings');
    mkdirSync(path.join(dir, 'state'));
    writeFileSync(path.join(dir, 'state', 'locations.last-good.json'), JSON.stringify([{ id: FOLDER, name: 'Main', root, default: true }]));
    const gate = camera(5000, { slug: 'gate', name: 'שער צפוני' });
    await db.ready();
    await db.sources.insertMany([{ _id: gate.id, slug: 'gate', name: gate.name, groups: [] }, ...Array.from({ length: 40 }, (_, i) => ({ _id: `other-${i}`, slug: `o-${i}`, name: `Camera ${i}`, groups: [] }))]);
    await makeHour({ recordings: db.recordings, sourceId: gate.id, slug: 'gate', root, t0: T0 });
    await db.sources.insertOne({ _id: 'newer', slug: 'newer', name: 'Newer', groups: [] });
    for (const [i, codec] of ['libx265', 'libx264'].entries()) {
      const file = path.join(root, `newer-${i}.ts`);
      await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25', '-t', '20', '-c:v', codec, '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '50', '-f', 'mpegts', file], { windowsHide: true });
      await db.recordings.insertOne({ origin: `newer/${i}`, sourceId: 'newer', slug: 'newer', state: 'stored', startUtc: new Date(T0 + i * 20_000), endUtc: new Date(T0 + (i + 1) * 20_000), durationMs: 20_000, size: statSync(file).size, enteredAt: new Date(T0), video: { codec: i ? 'h264' : 'hevc', width: 320, height: 180, fps: 25 }, hasAudio: false, locationId: FOLDER, folder: '', relPath: `newer-${i}.ts` });
    }
    // The same hour again, as if the old system had recorded the first 15 minutes of it as MP4.
    await db.sources.insertOne({ _id: 'older', slug: 'older', name: 'Older', groups: [] });
    for (const { _id, ...e } of await db.recordings.find({ sourceId: gate.id, startUtc: { $lt: new Date(T0 + 30 * 60_000) } }).toArray()) {
      void _id;
      const old = e.startUtc.getTime() < T0 + 15 * 60_000;
      const relPath = old ? `older/${e.startUtc.getTime()}.mp4` : e.relPath && `older/${e.startUtc.getTime()}.ts`;
      if (e.relPath) {
        const [from, to] = [path.join(root, e.relPath), path.join(root, relPath)];
        mkdirSync(path.dirname(to), { recursive: true });
        if (existsSync(from)) { if (old) await promisify(execFile)('ffmpeg', ['-v', 'error', '-i', from, '-c', 'copy', to], { windowsHide: true }).catch(() => copyFileSync(from, to)); else copyFileSync(from, to); }
      }
      await db.recordings.insertOne({ ...e, sourceId: 'older', origin: `older/${e.origin}`, ...(relPath ? { relPath } : {}), ...(old ? { container: 'mp4' } : {}) });
    }
    const accounts = new Accounts(db);
    await accounts.addUser({ username: 'admin', password: PASSWORD, role: 'administrator' });
    const app = createApp({ basePath: '/', accounts, db, config, getState: () => ({ parts: [], reports: {} }), log: { error: (e) => c.errors.push(e) } });
    c.listen = async () => { c.door = new HttpsDoor({ network, dataDir: dir, app, log: { info() {}, error: (e) => c.errors.push(e) } }); await c.door.start(); };
    c.away = () => c.door.stop();
    await c.listen();
    cleanup(suite, () => c.away());
    c.url = `https://nvr.localhost:${network.port}/`;
    c.trust = [keyOf(readFileSync(path.join(dir, 'certificate', 'server.crt')))];
    c.db = db;
  });

  for (const name of (process.env.BROWSERS ?? 'Chrome').split(',')) {
    test(name, { skip: installed(name) ? false : 'not installed' }, async (t) => {
      await c.db.throttle.deleteMany({});
      const b = await openBrowser(name, (x) => cleanup(t, () => x.close()), { trust: c.trust });
      const look = async () => read(await b.evaluate(LOOK));
      const click = (selector) => b.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
      const rate = (r) => b.evaluate(`[...document.querySelectorAll('.rates button')].find((x) => x.textContent === '${r}×').click()`);
      const fill = (selector, value) => b.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      /** Waits until the player stands still at this minute. */
      const at = (minute, what) => waitFor(`${name}: ${what}`, async () => { const r = await look().catch(() => null); return r && Math.abs(r.screen - minute) * 60 <= 1.1 && Math.abs(r.picture - minute) * 60 <= 1.1 && r; }, 15_000)
        .catch(async () => { assert.fail(`${what}: expected minute ${minute}, got ${JSON.stringify(await look())}`); });

      await t.test('a wrong password is refused, the right one signs in', async () => {
        await b.go(`${c.url}playback`);
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        await fill('input[name=username]', 'admin'); await fill('input[name=password]', 'wrong-password');
        await click('.login .primary');
        await b.until('the refusal', "!!document.querySelector('.login .notice')");
        await fill('input[name=password]', PASSWORD);
        await click('.login .primary');
        await b.until('the page', "!!document.querySelector('.search')");
      });

      await t.test('a camera is found with the keyboard, and the search starts playing', async () => {
        await b.evaluate('document.activeElement.blur()');
        await b.until('the cameras', "document.querySelectorAll('#camera-list li').length === 43");
        await b.key('/');
        await b.type('Camera 17');
        await b.until('the list', "document.querySelectorAll('#camera-list li').length === 1");
        await b.key('Enter');
        assert.equal(await b.evaluate("document.querySelector('#camera').value"), 'Camera 17');
        await fill('#camera', 'צפוני');
        await b.until('the list', "document.querySelector('#camera-list li')?.textContent === 'שער צפוני'");
        await b.key('Enter');
        await fill('input[type=date]', israel(T0).date); await fill('input[type=time]', '20:00');
        await b.evaluate("(() => { const i = document.querySelectorAll('input[type=time]')[1]; i.value = '20:30'; i.dispatchEvent(new Event('input', { bubbles: true })); })()");
        await click('.search .primary');
        await b.until('the video', "document.querySelector('video').currentTime > 1 && !document.querySelector('video').paused");
        same(await look(), 1.5, 'while playing');
        assert.equal(await b.evaluate("document.querySelectorAll('.span.damaged, .span.deleted').length"), 2);
      });

      await t.test('the keys jump exactly, and gaps do not count', async () => {
        await b.evaluate('document.activeElement.blur()');
        await b.key(' ');
        await b.until('the pause', "document.querySelector('video').paused");
        await b.key('Home'); await at(0, 'Home');
        await b.key('ArrowRight'); await at(5 / 60, 'right');
        await b.key('ArrowRight', { shift: true }); await at(35 / 60, 'shift and right');
        await b.key('ArrowLeft', { shift: true }); await at(5 / 60, 'shift and left');
        await b.key('ArrowLeft'); await at(0, 'left');
        await b.key('End'); await at(30 - 1 / 60, 'End');
        await b.key('?');
        await b.until('the help', "document.querySelector('dialog[open]') !== null");
        await b.key('Escape');
        await b.until('the help to close', "document.querySelector('dialog[open]') === null");
      });

      await t.test('a click on the timeline goes there, or to the nearest recording', async () => {
        const press = (minute) => b.evaluate(`(() => { const v = document.querySelector('.view'); const r = v.firstElementChild.getBoundingClientRect(); const o = { clientX: r.left + r.width * ${minute} / 30, clientY: r.top + 40, pointerId: 1, button: 0, bubbles: true };
          v.setPointerCapture = () => {}; for (const n of ['pointerdown', 'pointermove', 'pointerup']) v.dispatchEvent(new PointerEvent(n, o)); })()`);
        for (const [minute, expected] of [[7.5, 7.5], [25.25, 25.25], [2.1, 2.1], [12.8, 14], [10.2, 10 - 1 / 60], [16.75, 16.75]]) { await press(minute); await at(expected, `click at ${minute}`); }
      });

      await t.test('the address brings back the moment', async () => {
        const address = await b.evaluate('location.href');
        assert.match(address, /at=/);
        await b.go(address);
        await b.until('the page', "!!document.querySelector('.caption bdi.mono')");
        await at(16.75, 'after opening the address again');
      });

      await t.test('it plays to the end at every speed, over damaged and lost files, and the shown time stays true', async () => {
        await b.evaluate('document.activeElement.blur()');
        for (const [r, seconds] of [[0.5, 4], [1, 3], [2, 4], [4, 4], [8, 4]]) {
          await b.key('Home'); await at(0, 'start');
          await rate(r);
          if ((await look()).paused) await b.key(' ');
          const begin = Date.now();
          await b.until('movement', "document.querySelector('video').currentTime > 0.2");
          while (Date.now() - begin < seconds * 1000) { await wait(250); same(await look(), 0.8 + r * 0.6, `at ${r}×`); }
          await b.key(' ');
          await b.until('the pause', "document.querySelector('video').paused");
        }
        await b.key('Home'); await at(0, 'start');
        await rate(16); await b.key(' ');
        const begin = Date.now();
        const minutes = new Set();
        let last;
        await waitFor(`${name}: the end`, async () => { last = await look(); minutes.add(Math.floor(last.screen)); return last.ended || last.screen > 29.9; }, 400_000);
        t.diagnostic(`${name}: 23 minutes of video at 16× took ${((Date.now() - begin) / 1000).toFixed(0)} s`);
        for (const lost of [10, 11, 12, 13, 18, 19, 20]) assert.ok(!minutes.has(lost), `minute ${lost} was shown, but there is nothing`);
        assert.ok(minutes.has(9) && minutes.has(17) && minutes.has(28), [...minutes].join(' '));
        assert.equal(await b.evaluate("document.querySelectorAll('.span.damaged').length"), 2, 'the broken files are marked');
        await rate(1);
      });

      await t.test('when the server is away, the player waits and goes on', async () => {
        await b.key('Home');
        await wait(300);
        await c.away();
        await b.evaluate("(() => { const v = document.querySelector('.view'); const r = v.firstElementChild.getBoundingClientRect(); const o = { clientX: r.left + r.width * 0.75, clientY: r.top + 40, pointerId: 1, button: 0, bubbles: true }; v.setPointerCapture = () => {}; for (const n of ['pointerdown', 'pointerup']) v.dispatchEvent(new PointerEvent(n, o)); })()");
        await b.until('the message', "document.querySelector('.over')?.getAttribute('role') === 'alert'", 30_000);
        await wait(1500);
        await c.listen();
        await waitFor('the picture', async () => { const r = await look(); return r.screen >= 22.4 && r.screen < 24 && Math.abs(r.picture - r.screen) * 60 < 1.5; }, 30_000);
        assert.equal(await b.evaluate("document.querySelectorAll('.span.damaged').length"), 2, 'no good file was called damaged');
      });

      await t.test('H.265 is played, or the page says that this browser can not. It is never called damaged', async () => {
        const open = async (from, to) => { await b.go(`${c.url}playback?camera=newer&from=${new Date(T0 + from).toISOString()}&to=${new Date(T0 + to).toISOString()}`); await b.until('the page', "!!document.querySelector('.timeline') && (document.querySelector('.over') || document.querySelector('video').readyState >= 2)"); await b.evaluate("document.querySelector('video').play().then(() => 1, () => 0)"); };
        await open(0, 20_000);
        const plays = await b.evaluate("MediaSource.isTypeSupported('video/mp4; codecs=\"hvc1.1.6.L93.B0\"')");
        if (plays) await b.until('pictures', "document.querySelector('video').currentTime > 1 && document.querySelector('video').videoWidth === 320");
        else await b.until('the reason', "document.querySelector('.over')?.innerText.includes('H.265')");
        // Then comes a file that every browser can play.
        await open(0, 40_000);
        await b.until('the second file', "document.querySelector('video').currentTime > 0.5");
        if (!plays) assert.match(await b.evaluate("document.querySelector('.caption bdi.mono').textContent"), /20:00:2\d$/);
        assert.equal(await b.evaluate("document.querySelectorAll('.span.damaged').length"), 0);
        t.diagnostic(`${name}: H.265 is ${plays ? 'played' : 'not played'}`);
      });

      await t.test('old MP4 recordings play like new ones, and the change from one to the other', async () => {
        await b.go(`${c.url}playback?camera=older&from=${new Date(T0).toISOString()}&to=${new Date(T0 + 30 * 60_000).toISOString()}`);
        await b.until('the page', "!!document.querySelector('.caption bdi.mono') && document.querySelector('video').readyState >= 2");
        await b.evaluate("document.querySelector('video').play().then(() => 1, () => 0)");
        const go = async (minute) => {
          await b.evaluate(`(() => { const v = document.querySelector('.view'); const r = v.firstElementChild.getBoundingClientRect(); const o = { clientX: r.left + r.width * ${minute} / 30, clientY: r.top + 40, pointerId: 1, button: 0, bubbles: true }; v.setPointerCapture = () => {}; for (const n of ['pointerdown', 'pointerup']) v.dispatchEvent(new PointerEvent(n, o)); })()`);
          await waitFor(`minute ${minute}`, async () => { const r = await look().catch(() => null); return r && r.screen >= minute - 0.05 && r.screen < minute + 1 && Math.abs(r.picture - r.screen) * 60 < 1.6; }, 20_000);
        };
        for (const [minute, r] of [[0.2, 1], [4.5, 4], [8.2, 8], [14.6, 2]]) {
          await go(minute); await rate(r);
          const begin = Date.now();
          while (Date.now() - begin < 4000) { await wait(250); same(await look(), 0.8 + r * 0.6, `at ${r}×`); }
          await rate(1);
        }
        await waitFor('a new recording after the old ones', async () => (await look()).screen > 15.05, 60_000);
      });

      await t.test('signing out closes everything', async () => {
        await b.evaluate("[...document.querySelectorAll('.me button')].at(-1).click()");
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        assert.equal(await b.evaluate("fetch('api/cameras').then((r) => r.status)"), 401);
        const bad = b.problems().filter((p) => !/401|404|400|ERR_CONNECTION|NetworkError|favicon|api\//.test(p));
        assert.deepEqual(bad, []);
        assert.deepEqual(c.errors, []);
      });
    });
  }
});
