// Drives a real, hidden browser with an empty profile. Chrome and Edge understand CDP, Firefox understands WebDriver BiDi.
import { spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { freePort, waitFor } from './helpers.js';

const PROGRAMS = {
  Chrome: ['C:/Program Files/Google/Chrome/Application/chrome.exe'],
  Edge: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
  Firefox: ['C:/Program Files/Mozilla Firefox/firefox.exe'],
};
const KEYS = { ' ': { code: 'Space', bidi: ' ' }, ArrowRight: { code: 'ArrowRight', bidi: '\uE014', vk: 39 }, ArrowLeft: { code: 'ArrowLeft', bidi: '\uE012', vk: 37 }, Home: { code: 'Home', bidi: '\uE011', vk: 36 }, End: { code: 'End', bidi: '\uE010', vk: 35 }, Enter: { code: 'Enter', bidi: '\uE007', vk: 13 }, Escape: { code: 'Escape', bidi: '\uE00C', vk: 27 }, Tab: { code: 'Tab', bidi: '\uE004', vk: 9 }, ArrowDown: { code: 'ArrowDown', bidi: '\uE015', vk: 40 } };

/** A connection that sends numbered messages and waits for the answers. */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error(`no connection to ${url}`)); });
  let next = 0;
  const open = new Map();
  const events = [];
  socket.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id === undefined) { events.push(d); return; }
    const { resolve, reject } = open.get(d.id);
    open.delete(d.id);
    if (d.error) reject(new Error(typeof d.error === 'string' ? `${d.error}: ${d.message}` : d.error.message)); else resolve(d.result);
  };
  return { events, close: () => socket.close(), send: (method, params = {}, more = {}) => new Promise((resolve, reject) => {
    next += 1;
    const timer = setTimeout(() => reject(new Error(`no answer within 30 s to ${method} ${JSON.stringify(params).slice(0, 300)}`)), 30_000);
    open.set(next, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    socket.send(JSON.stringify({ id: next, method, params, ...more }));
  }) };
}

/** The fingerprint of the key in a certificate. */
export const keyOf = (pem) => createHash('sha256').update(new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');

export const installed = (name) => PROGRAMS[name].some((p) => existsSync(p));

/**
 * `trust`: keys of certificates, from `keyOf`, that Chrome and Edge accept. Nothing is installed in Windows.
 * `onOpen` gets it at once, so that it can be closed when starting fails.
 * {evaluate(js), go(url), key(name, {shift}), type(text), until(what, js), problems(), close()}
 */
export async function openBrowser(name, onOpen, { width = 1360, height = 900, trust = [] } = {}) {
  const profile = mkdtempSync(path.join(tmpdir(), 'archivon-browser-'));
  const port = await freePort();
  const program = PROGRAMS[name].find((p) => existsSync(p));
  const firefox = name === 'Firefox';
  if (firefox) {
    writeFileSync(path.join(profile, 'user.js'), ['media.autoplay.default=0', 'browser.shell.checkDefaultBrowser=false', 'datareporting.policy.dataSubmissionEnabled=false', 'toolkit.telemetry.enabled=false', 'app.update.auto=false', 'browser.aboutwelcome.enabled=false', 'app.normandy.enabled=false', 'remote.active-protocols=1']
      .map((l) => { const [k, v] = l.split('='); return `user_pref("${k}", ${v});`; }).join('\n'));
  }
  const args = firefox ? ['--headless', '--no-remote', '--profile', profile, `--remote-debugging-port=${port}`, `--width=${width}`, `--height=${height}`]
    : [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-networking', '--disable-sync', '--disable-component-update', ...(trust.length ? [`--ignore-certificate-errors-spki-list=${trust.join(',')}`] : []), `--window-size=${width},${height}`, 'about:blank'];
  const child = spawn(program, args, { stdio: 'ignore' });
  const b = {};
  b.close = async () => {
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    await Promise.race([b.end?.(), gone, new Promise((resolve) => { setTimeout(resolve, 3000); })]);
    // Some leave helper programs behind, so everything below it is ended too.
    if (child.exitCode === null) { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }); await gone; }
    for (let i = 0; i < 40; i += 1) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { await new Promise((resolve) => { setTimeout(resolve, 250); }); } }
  };
  onOpen(b);
  if (firefox) {
    const c = await waitFor('Firefox', () => connect(`ws://127.0.0.1:${port}/session`).catch(() => null));
    await c.send('session.new', { capabilities: {} });
    // The first tab of Firefox shows a page of its own, which may not be controlled.
    const { context } = await c.send('browsingContext.create', { type: 'tab' });
    await c.send('session.subscribe', { events: ['log.entryAdded'] });
    await c.send('browsingContext.setViewport', { context, viewport: { width, height } });
    b.evaluate = async (js) => {
      const r = await c.send('script.evaluate', { expression: `(async () => JSON.stringify((await (${js})) ?? null))()`, target: { context }, awaitPromise: true, userActivation: true });
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
      return JSON.parse(r.result.value);
    };
    b.go = (url) => c.send('browsingContext.navigate', { context, url, wait: 'complete' });
    b.key = (k, { shift = false } = {}) => {
      const value = KEYS[k]?.bidi ?? k;
      const press = [{ type: 'keyDown', value }, { type: 'keyUp', value }];
      return c.send('input.performActions', { context, actions: [{ type: 'key', id: 'keys', actions: shift ? [{ type: 'keyDown', value: '\uE008' }, ...press, { type: 'keyUp', value: '\uE008' }] : press }] });
    };
    b.problems = () => c.events.filter((e) => e.method === 'log.entryAdded' && e.params.level === 'error').map((e) => e.params.text);
    b.end = () => c.send('browser.close').catch(() => {});
  } else {
    const c = await waitFor(name, async () => { try { return await connect((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl); } catch { return null; } });
    const { targetInfos } = await c.send('Target.getTargets');
    const { sessionId } = await c.send('Target.attachToTarget', { targetId: targetInfos.find((x) => x.type === 'page').targetId, flatten: true });
    const send = (method, params) => c.send(method, params, { sessionId });
    await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    b.evaluate = async (js) => {
      const r = await send('Runtime.evaluate', { expression: `(async () => (await (${js})) ?? null)()`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    b.go = async (url) => { c.events.length = 0; await send('Page.navigate', { url }); await waitFor('the page', () => c.events.some((e) => e.method === 'Page.loadEventFired')); };
    b.key = async (k, { shift = false } = {}) => {
      const p = { key: k, code: KEYS[k]?.code ?? '', windowsVirtualKeyCode: KEYS[k]?.vk ?? k.toUpperCase().charCodeAt(0), modifiers: shift ? 8 : 0, ...(k.length === 1 ? { text: k } : k === 'Enter' ? { text: '\r' } : {}) };
      await send('Input.dispatchKeyEvent', { type: p.text ? 'keyDown' : 'rawKeyDown', ...p });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...p, text: undefined });
    };
    b.problems = () => c.events.flatMap((e) => (e.method === 'Runtime.exceptionThrown' ? [e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text]
      : e.method === 'Log.entryAdded' && e.params.entry.level === 'error' ? [`${e.params.entry.text} ${e.params.entry.url ?? ''}`] : e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error' ? [JSON.stringify(e.params.args.map((a) => a.value ?? a.description))] : []));
    /** Only Chrome and Edge: a mouse that goes from one place to another with its button down. */
    b.drag = async ([x, y], [toX, toY]) => {
      const mouse = (type, px, py) => send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', buttons: 1, clickCount: 1 });
      await mouse('mousePressed', x, y);
      for (let i = 1; i <= 5; i += 1) await mouse('mouseMoved', x + (toX - x) * i / 5, y + (toY - y) * i / 5);
      await mouse('mouseReleased', toX, toY);
    };
    /** Only Chrome and Edge: another window size, and a picture of the whole page. */
    b.size = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
    b.picture = async (file) => {
      const [width, height] = await b.evaluate('[innerWidth, document.documentElement.scrollHeight]');
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      await b.size(width, 900);
    };
    b.end = () => c.send('Browser.close').catch(() => {});
  }
  b.type = async (text) => { for (const k of text) await b.key(k); };
  b.until = (what, js, ms) => waitFor(`${name}: ${what}`, () => b.evaluate(js), ms);
  return b;
}
