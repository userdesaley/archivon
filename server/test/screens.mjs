// Uses the administration screens in real browsers, with a running Archivon: npm run test:browsers
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { installed, openBrowser } from './browser.mjs';
import { ADMIN, camera, cleanup, freeUdpPort, makeVideo, send, startArchivon, startDatabase, tempDir, waitFor } from './helpers.js';
import { rtspCamera, withLogin } from './made-up-cameras.js';

const PAGES = ['overview', 'playback', 'cameras', 'storage', 'users', 'roles', 'audit', 'settings', 'diagnostics'];
const CAMERA_PASSWORD = 'Pä:ss@w/ord 7%'; // clean-ok: made-up
const EVIL = '<img src=x onerror="window.hacked=1">';

describe('administration in real browsers', () => {
  const undo = [];
  const suite = { after: (fn) => undo.push(fn) };
  const c = {};
  after(async () => { for (const fn of undo.reverse()) await fn(); });
  before(async () => {
    const dir = tempDir(suite);
    c.video = await makeVideo(dir);
    c.cameras = [camera(await freeUdpPort(), { name: 'שער צפוני', groups: ['north'] }), camera(await freeUdpPort(), { name: 'Yard' })];
    for (const x of c.cameras) send(suite, c.video, x);
    const uri = (await startDatabase(suite)).uri('screens');
    c.rtsp = await rtspCamera(suite, c.video, { user: 'viewer7', password: CAMERA_PASSWORD });
    c.root = path.join(dir, 'recordings');
    c.app = await startArchivon(suite, dir, c.cameras, { database: uri, locations: [{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Main', root: c.root, default: true }] });
    await waitFor('both to record', async () => (await c.app.health())?.recording.cameras.every((x) => x.state === 'healthy'));
  });

  for (const name of (process.env.BROWSERS ?? 'Chrome,Edge,Firefox').split(',')) {
    test(name, { skip: installed(name) ? false : 'not installed' }, async (t) => {
      const b = await openBrowser(name, (x) => cleanup(t, () => x.close()));
      const tag = name.toLowerCase();
      const q = JSON.stringify;
      const fill = (selector, value) => b.evaluate(`(() => { const i = document.querySelector(${q(selector)}); i.value = ${q(value)}; i.dispatchEvent(new Event(i.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
      /** Fills a field by the text of its label, in the open window or else on the page. */
      const field = (label, value) => b.evaluate(`(() => { const root = document.querySelector('dialog[open]') ?? document.querySelector('main'); const l = [...root.querySelectorAll('label')].find((x) => x.firstChild.textContent.trim().startsWith(${q(label)})); const i = l.querySelector('input, select');
        i.value = ${q(value)}; i.dispatchEvent(new Event(i.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
      const press = (text, within = "(([...document.querySelectorAll('dialog[open]')].at(-1)) ?? document.querySelector('main'))") => b.evaluate(`[...${within}.querySelectorAll('button, summary')].find((x) => x.textContent.trim() === ${q(text)} && !x.disabled).click()`);
      const row = (text) => `[...document.querySelectorAll('main tbody tr')].find((x) => x.textContent.includes(${q(text)}))`;
      const shows = (text, what = text) => b.until(what, `document.querySelector('main').innerText.includes(${q(text)}) || [...document.querySelectorAll('dialog[open], .toast')].some((x) => x.innerText.includes(${q(text)}))`, 20_000).catch(async (x) => { throw new Error(`${x.message}; the screen says: ${await b.evaluate("([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.querySelector('main')).innerText.slice(0, 1500)")}`); });
      const closed = () => b.until('the window to close', "!document.querySelector('dialog[open]')");
      const open = async (page) => { await b.go(c.app.url + page); await b.until(page, "!!document.querySelector('main h1, main .search')"); };

      await t.test('after signing in, the overview comes first', async () => {
        await b.go(c.app.url);
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        await b.evaluate("(localStorage.setItem('language', 'en'), 1)");
        await b.go(c.app.url);
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        await fill('input[name=username]', ADMIN.username); await fill('input[name=password]', ADMIN.password);
        await b.evaluate("document.querySelector('.login .primary').click()");
        await shows('2 Healthy');
      });

      await t.test('a camera: mistakes stay in the form, it is tried, saved, shown as text, and removed', async () => {
        await open('cameras');
        await b.until('the list', `!!${row('Yard')}`);
        await press('Add camera');
        await field('Name', EVIL); await field('Folder name', `evil-${tag}`); await field('Connection', 'udp-unicast');
        await field('Address', '127.0.0.1'); await field('Port', String(c.cameras[0].port));
        await press('Try it');
        await shows('already being recorded');
        await press('Save');
        await shows('Another camera uses this address and port.');
        assert.equal(await b.evaluate("document.querySelectorAll('dialog[open] [aria-invalid=true]').length"), 1);
        await field('Port', String(await freeUdpPort()));
        await press('Save');
        await closed();
        await b.until('the new camera', `${row(`evil-${tag}`)}?.querySelector('th').innerText.includes(${q(EVIL)})`);
        await press('Change', row(`evil-${tag}`));
        await press('Remove');
        await shows('Its recordings stay');
        await press('Remove');
        await closed();
        await b.until('it to be gone', `!${row(`evil-${tag}`)}`);
        await b.evaluate("document.querySelector('main summary').click()");
        await shows(EVIL);
        assert.equal(await b.evaluate("window.hacked === undefined && document.querySelectorAll('main img').length === 0"), true);
      });

      await t.test('a camera with a login: the pasted address is taken apart, and the password is never shown again', async () => {
        await open('cameras');
        await b.until('the list', `!!${row('Yard')}`);
        await press('Add camera');
        await field('Name', `Login ${tag}`);
        const paste = (text) => b.evaluate(`(() => { const i = [...document.querySelectorAll('dialog[open] label')].find((x) => x.firstChild.textContent.startsWith('Complete address')).querySelector('input'); i.value = ${q(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        const values = () => b.evaluate("Object.fromEntries([...document.querySelectorAll('dialog[open] label')].map((l) => [l.firstChild.textContent.trim(), l.querySelector('input, select')?.value]))");
        await paste(withLogin(c.rtsp.url, 'viewer7', 'wrong/one'));
        const now = await values();
        assert.deepEqual([now['Complete address'], now['User name at the camera'], now['Password at the camera'], now.Connection], [c.rtsp.url, 'viewer7', 'wrong/one', 'rtsp']);
        await press('Try it');
        await shows('refused the name or password');
        await field('Password at the camera', CAMERA_PASSWORD);
        await press('Try it');
        await shows('The camera sends');
        await press('Save'); await closed();
        await b.until('the camera', `${row(`Login ${tag}`)}?.innerText.includes(${q(c.rtsp.url)})`);
        await press('Change', row(`Login ${tag}`));
        await shows('Stored. It is never shown.');
        assert.equal((await values())['Password at the camera'], '');
        assert.equal(await b.evaluate(`document.documentElement.outerHTML.includes(${q(CAMERA_PASSWORD)})`), false);
        await paste(c.rtsp.url.replace('127.0.0.1', 'localhost'));
        await press('Save');
        await shows('Type the password again');
        await press('Remove'); await press('Remove'); await closed();
        await b.until('it to be gone', `!${row(`Login ${tag}`)}`);
      });

      await t.test('a storage folder is checked', async () => {
        await open('storage');
        await shows('Available');
        await press('Change'); await press('Check folder');
        await shows('can be read and written');
        await b.key('Escape');
        await closed();
        await press('Compare now');
        await shows('files compared');
      });

      await t.test('a role and a user are made, changed, and the last administrator stays', async () => {
        await open('roles');
        await shows('Watch recordings');
        await press('New role');
        await field('Name of the role', `Guards ${tag}`);
        await press('Save'); await closed();
        await shows(`Guards ${tag}`);
        await open('users');
        await b.until('the list', `!!${row('admin')}`);
        await press('Add user');
        await field('User name', `dana-${tag}`); await field('Name', EVIL); await field('First password', ADMIN.password);
        await b.evaluate(`(() => { const s = document.querySelector('dialog[open] select'); s.value = [...s.options].find((o) => o.text === 'Guards ${tag}').value; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await press('Save'); await closed();
        await b.until('the user', `${row(`dana-${tag}`)}?.innerText.includes('Guards ${tag}')`);
        assert.equal(await b.evaluate(`${row('admin')}.querySelector('button').disabled`), true);
      });

      await t.test('settings count, and the name changes everywhere at once', async () => {
        await open('settings');
        await shows('General settings');
        const hours = { chrome: '9', edge: '10', firefox: '11' }[tag];
        await field('Sign out after no activity', hours);
        await b.evaluate("document.querySelectorAll('main > form')[1].requestSubmit()");
        await shows('The settings were saved');
        await b.evaluate("document.querySelector('main summary').click()");
        await shows(hours);
        await field('Name in English', `Night ${tag}`);
        await b.evaluate("document.querySelector('main form').requestSubmit()");
        await b.until('the name', `document.querySelector('.brand').innerText.includes('Night ${tag}') && document.title.includes('Night ${tag}')`);
        await field('Name in English', '');
        await b.evaluate("document.querySelector('main form').requestSubmit()");
        await b.until('the standard name', "document.querySelector('.brand').innerText.includes('Archivon')");
      });

      await t.test('a part is restarted, and logs are shown', async () => {
        await open('diagnostics');
        await shows('Indexer');
        await b.until('log lines', "document.querySelectorAll('.log li').length > 0");
        const pid = "[...document.querySelectorAll('.parts li')].find((x) => x.innerText.includes('Indexer')).querySelector('dd').innerText";
        const old = await b.evaluate(pid);
        await b.evaluate("[...document.querySelectorAll('.parts li')].find((x) => x.innerText.includes('Indexer')).querySelector('button').click()");
        await press('Restart'); await closed();
        await b.until('a new process', `!['—', ${q(old)}].includes(${pid})`, 30_000);
        await open('audit');
        await shows('Part of the system restarted');
      });

      await t.test('a window opens and closes with the keyboard, and the focus returns', async () => {
        await open('users');
        await b.until('the list', `!!${row('admin')}`);
        await b.evaluate("document.querySelector('main button').focus()");
        await b.key('Enter');
        await b.until('the window', "document.querySelector('dialog[open]')?.contains(document.activeElement)");
        await b.key('Escape'); await closed();
        assert.equal(await b.evaluate("document.activeElement === document.querySelector('main button')"), true);
      });

      await t.test('every page fits, in both languages, and no text is missing', async () => {
        for (const width of b.size ? [1360, 390] : [1360]) {
          if (b.size) await b.size(width, 900);
          for (const language of ['he', 'en']) {
            await b.evaluate(`(localStorage.setItem('language', '${language}'), 1)`);
            for (const p of [...PAGES, `camera?id=${c.cameras[0].id}`]) {
              await open(p);
              await new Promise((resolve) => { setTimeout(resolve, 400); });
              const r = await b.evaluate("({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, dir: document.documentElement.dir, raw: document.body.innerText.match(/\\b(?:page|field|error|audit|detail|folder|camera|cause|look|state|part|event|setting|wrong|permission|role|unit)\\.[a-zA-Z-]+\\b/g) })");
              assert.deepEqual(r, { over: 0, dir: language === 'he' ? 'rtl' : 'ltr', raw: null }, `${p} ${language} ${width}`);
            }
          }
        }
        const bad = b.problems().filter((p) => !/401|400|409|favicon/.test(p));
        assert.deepEqual(bad, []);
      });
    });
  }
});
