// Uses the administration screens in real browsers, with a running Archivon: npm run test:browsers
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { installed, keyOf, openBrowser } from './browser.mjs';
import { ADMIN, camera, cleanup, freePort, freeUdpPort, makeVideo, send, startArchivon, startDatabase, tempDir, waitFor } from './helpers.js';
import { rtspCamera, withLogin } from './made-up-cameras.js';

const PAGES = ['overview', 'live', 'playback', 'alerts', 'cameras', 'storage', 'users', 'roles', 'audit', 'settings', 'diagnostics', 'about'];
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
    // Two alerts from earlier, so that nobody has to wait for one: the first has ended, the second is about fifty cameras.
    const now = Date.now();
    const none = { endedAt: null, checkedAt: null, checkedBy: null };
    const about = (list, since, endedAt) => list.map(([id, name]) => ({ id, name, groups: [], detail: null, since, ...none, endedAt }));
    const earlier = [about([['x', EVIL]], now - 7_200_000, now - 3_600_000), about(Array.from({ length: 50 }, (_, i) => [`y${i}`, `Far ${i}`]), now - 600_000, now - 300_000)]
      .map((cameras, i) => ({ id: `earlier-${i}`, rule: 'camera-offline', level: 'urgent', key: null, name: null, detail: null, since: cameras[0].since, startedAt: cameras[0].since, ...none, endedAt: cameras[0].endedAt, times: 1, cameras }));
    mkdirSync(path.join(dir, 'state'), { recursive: true });
    writeFileSync(path.join(dir, 'state', 'alerts.json'), JSON.stringify({ alerts: earlier, pauses: [], dirty: earlier.map((a) => a.id), restarts: {} }));
    // Over HTTPS, with the certificate that Archivon makes itself, as people on other computers open it.
    const network = { host: '127.0.0.1', port: await freePort(), names: ['nvr.localhost'], certificate: 'own' };
    c.app = await startArchivon(suite, dir, c.cameras, { network, database: uri, locations: [{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Main', root: c.root, default: true }] });
    c.url = `https://nvr.localhost:${network.port}/`;
    c.trust = [keyOf(readFileSync(path.join(dir, 'certificate', 'server.crt')))];
    await waitFor('both to record', async () => (await c.app.health())?.recording.cameras.every((x) => x.state === 'healthy'));
  });

  for (const name of (process.env.BROWSERS ?? 'Chrome').split(',')) {
    test(name, { skip: installed(name) ? false : 'not installed' }, async (t) => {
      const b = await openBrowser(name, (x) => cleanup(t, () => x.close()), { trust: c.trust });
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
      const open = async (page) => { await b.go(c.url + page); await b.until(page, "!!document.querySelector('main h1, main .search')"); };

      await t.test('after signing in, the overview comes first', async () => {
        await b.go(c.url);
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        await b.evaluate("(localStorage.setItem('language', 'en'), 1)");
        await b.go(c.url);
        await b.until('the login', "!!document.querySelector('input[name=username]')");
        await fill('input[name=username]', ADMIN.username); await fill('input[name=password]', ADMIN.password);
        await b.evaluate("document.querySelector('.login .primary').click()");
        await shows('2 Healthy');
        assert.deepEqual(await b.evaluate('[location.protocol, isSecureContext, document.cookie]'), ['https:', true, ''], 'no script can read the cookie');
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

      await t.test('rules for deleting count only after somebody saw what they delete', async () => {
        await open('storage');
        await shows('The system deletes nothing by itself.');
        await press('Set up');
        await field('Keep recordings for', '0');
        await press('Show what will be deleted');
        assert.equal(await b.evaluate("document.querySelector('dialog[open] input[type=number]').validity.valid"), false);
        await field('Keep recordings for', '40');
        await press('Show what will be deleted');
        await shows('Nothing is deleted now.');
        assert.equal((await b.evaluate("fetch('api/deletion').then((r) => r.json())")).rules.on, false);
        await press('Turn on');
        await closed();
        await shows('Recordings are kept for 40 days');
        await press('Change', "document.querySelector('[aria-labelledby=deletion-title]')");
        await b.evaluate("document.querySelector('dialog[open] input[type=checkbox]').click()");
        await press('Save');
        await closed();
        await shows('The system deletes nothing by itself.');
      });

      await t.test('alerts are counted in the menu, checked off, found again, and paused', async () => {
        await open('alerts');
        const count = "Number(document.querySelector('#menu .count')?.textContent ?? 0)";
        const boxes = (n) => `[...document.querySelectorAll('section')].find((x) => x.querySelector('h2').textContent === '${n}')?.querySelectorAll('.alert .seen input')`;
        await b.until('two alerts', `${boxes('Open or not checked yet')}?.length === 2 && ${count} === 2`);
        assert.equal(await b.evaluate("window.hacked === undefined && document.querySelectorAll('main img').length === 0"), true);
        // The boxes of live view are black. Their style must not reach the check mark of an alert.
        assert.equal(await b.evaluate("getComputedStyle(document.querySelector('.alert .seen')).backgroundColor + getComputedStyle(document.querySelector('.alert .seen')).flexDirection"), 'rgba(0, 0, 0, 0)row');
        await shows('50 cameras, 0 still in trouble');
        await b.evaluate(`${boxes('Open or not checked yet')}[1].click()`);
        await b.until('one left', `${boxes('Open or not checked yet')}.length === 1 && ${count} === 1`);
        await shows('Checked by admin');
        // Taken back in the list of all alerts
        await b.evaluate(`[...${boxes('All alerts')}].find((x) => x.checked).click()`);
        await b.until('two again', `${boxes('Open or not checked yet')}.length === 2 && ${count} === 2`);
        await press('Check all');
        await shows('No alerts.');
        await b.until('no number', `${count} === 0`);
        await press('Pause alerts');
        await b.until('the window', "document.querySelector('dialog[open] select') !== null");
        await b.evaluate("(() => { const s = document.querySelector('dialog[open] select'); s.value = [...s.options].find((o) => o.text === 'Yard').value; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
        await press('Pause alerts'); await closed();
        await shows('Alerts are paused for the camera Yard.');
        await press('End the pause');
        await b.until('the pause to end', "!document.querySelector('main').innerText.includes('Alerts are paused for')");
        await b.evaluate("[...document.querySelectorAll('main summary')].find((x) => x.textContent.includes('When alerts start')).click()");
        await b.evaluate("(() => { const r = document.querySelector('.rule'); const i = r.querySelector('input[type=number]'); i.value = '7'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelectorAll('.rule')[4].querySelector('input').click(); document.querySelector('.history form').requestSubmit(); })()");
        await shows('The rules were saved');
        await b.evaluate("[...document.querySelectorAll('main summary')].at(-1).click()");
        await shows('Recording is paused, the disk is nearly full: — → No');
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

      await t.test('a given password is good for one sign-in, and then a new one must be chosen', async () => {
        const send = (p, body) => b.evaluate(`fetch('${p}', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: ${q(JSON.stringify(body))} }).then((r) => r.status)`);
        const login = async (password) => {
          await b.go(c.url);
          await b.until('the login', "!!document.querySelector('input[name=username]:not(.unseen)')");
          await fill('input[name=username]', `dana-${tag}`); await fill('input[name=password]', password);
          await b.evaluate("document.querySelector('.login .primary').click()");
        };
        await send('api/sign-out', {});
        await login(ADMIN.password);
        await b.until('the demand', "document.querySelector('.login h2')?.textContent === 'Choose a new password' && !document.querySelector('nav')");
        await b.go(`${c.url}cameras`);
        await b.until('the demand on every address', "document.querySelector('.login h2')?.textContent === 'Choose a new password'");
        const choose = async (after, again = after) => { for (const [n, v] of Object.entries({ before: ADMIN.password, after, again })) await fill(`input[name=${n}]`, v); await b.evaluate("document.querySelector('.login form').requestSubmit()"); };
        await choose(ADMIN.password);
        await b.until('the refusal', "document.querySelector('.login .notice')?.textContent.includes('same as the old one')");
        await choose(`my own word ${tag}`);
        await b.until('the login', "!!document.querySelector('input[name=password]')");
        await login(`my own word ${tag}`);
        await b.until('the page', "!!document.querySelector('.search')");
        await send('api/sign-out', {});
        await send('api/sign-in', ADMIN);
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

      await t.test('an open page loads itself again after an update, but not while something could be lost', async () => {
        // The server seems to offer another version. After loading again, the page sees the real one.
        const update = (version) => b.evaluate(`(() => { window.old = true; window.asked = 0; const real = window.fetch; window.fetch = async (url, o) => { if (String(url).includes('api/')) return real(url, o); window.asked += 1; return new Response('<script type="module" crossorigin src="./assets/index-${version}.js"></script>'); }; document.dispatchEvent(new Event('visibilitychange')); })()`);
        const asked = () => b.until('the question', 'window.asked > 0').then(() => new Promise((resolve) => { setTimeout(resolve, 500); }));
        const fresh = (what) => b.until(what, "window.old === undefined && !!document.querySelector('main h1, main .search')");
        const still = () => b.evaluate('window.old === true');
        await open('overview');
        await b.evaluate("(window.old = true, document.dispatchEvent(new Event('visibilitychange')), 1)");
        await new Promise((resolve) => { setTimeout(resolve, 1_000); });
        assert.equal(await still(), true, 'the same version');
        await update(`${tag}1`); await fresh('the overview again');
        await update(`${tag}1`); await asked();
        assert.equal(await still(), true, 'only once for each version');
        await open('settings'); await b.until('the form', "!!document.querySelector('main input')");
        await b.evaluate("document.querySelector('main input').dispatchEvent(new Event('input', { bubbles: true }))");
        await update(`${tag}2`); await asked();
        assert.equal(await still(), true, 'typed text stays');
        await b.evaluate("document.querySelector('nav a[href$=playback]').click()");
        await fresh('the new version with the next screen');
        assert.equal(await b.evaluate('location.pathname'), '/playback');
        await update(`${tag}3`); await asked();
        assert.equal(await still(), true, 'a recording is not interrupted');
        await open('users'); await press('Add user'); await b.until('the window', "!!document.querySelector('dialog[open]')");
        await update(`${tag}4`); await asked();
        assert.equal(await still(), true, 'an open window stays');
        await b.key('Escape'); await closed();
      });

      await t.test('every page fits, in both languages, and no text is missing', async () => {
        for (const width of b.size ? [1360, 390] : [1360]) {
          if (b.size) await b.size(width, 900);
          for (const language of ['he', 'en']) {
            await b.evaluate(`(localStorage.setItem('language', '${language}'), 1)`);
            for (const p of [...PAGES, `camera?id=${c.cameras[0].id}`]) {
              await open(p);
              await new Promise((resolve) => { setTimeout(resolve, 400); });
              const r = await b.evaluate("({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, dir: document.documentElement.dir, raw: document.body.innerText.match(/\\b(?:page|field|error|audit|detail|folder|camera|cause|look|state|part|event|setting|wrong|permission|role|unit|alert|alerts|rules|pause)\\.[a-zA-Z-]+\\b/g) })");
              assert.deepEqual(r, { over: 0, dir: language === 'he' ? 'rtl' : 'ltr', raw: null }, `${p} ${language} ${width}`);
            }
          }
        }
        const bad = b.problems().filter((p) => !/401|400|409|favicon/.test(p));
        assert.deepEqual(bad, []);
      });

      await t.test('the search knows a new name at once, also on an open page, and marks a removed camera', async () => {
        await open('playback');
        const api = (address, body) => b.evaluate(`fetch(${q(address)}, ${body ? `{ method: 'POST', headers: { 'x-archivon': '1', 'content-type': 'application/json' }, body: ${q(JSON.stringify(body))} }` : '{}'}).then((r) => r.json())`);
        const listed = "[...document.querySelectorAll('#camera-list li')].map((x) => x.innerText.trim())";
        // Events, because a window in the background gets no focus.
        const ask = () => b.evaluate("(() => { const i = document.querySelector('#camera'); i.dispatchEvent(new Event('blur')); i.click(); })()");
        await ask();
        await b.until('the old name', `${listed}.includes('Yard')`);
        const { version, cameras } = await api('api/sources');
        const { status: _, ...yard } = cameras.find((x) => x.name === 'Yard');
        void _;
        const renamed = await api('api/sources/save', { version, camera: { ...yard, name: 'Garden' } });
        assert.ok(renamed.version, JSON.stringify(renamed));
        await ask();
        await b.until('the new name', `${listed}.includes('Garden') && !${listed}.includes('Yard')`, 3_000);
        await fill('#camera', 'gard');
        assert.deepEqual(await b.evaluate(listed), ['Garden']);
        await b.evaluate("document.querySelector('#camera-list li').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))");
        assert.equal(await b.evaluate("document.querySelector('#camera').value"), 'Garden');
        // Its open file is closed and entered now, so it has recordings.
        await api('api/sources/remove', { id: yard.id, version: renamed.version });
        await waitFor('the mark', async () => { await ask(); await new Promise((resolve) => { setTimeout(resolve, 400); }); return (await b.evaluate(listed)).at(-1) === 'Garden · removed camera'; }, 30_000).catch(async (x) => { throw new Error(`${x.message}; the list: ${await b.evaluate(listed)}`); });
        if (process.env.PICTURE) await b.picture(process.env.PICTURE);
      });
    });
  }
});
