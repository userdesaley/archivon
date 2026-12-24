// A long run with many made-up cameras: node test/soak.mjs [cameras] [minutes] [viewers] [changes]
// With "changes", other cameras are added, changed and removed all the time, as on the screen.
// With "mixed" instead, the cameras are of all types, while others have a wrong password or come and go.
// With "old", 3000 files of the old system are taken over and checked at the same time.
// With "live", the viewers watch live: they change the layout all the time, freeze or disappear, and one of them is a real Chrome window.
// Checks that no minute is missing in the storage folder, and measures what Archivon costs. Not part of "npm test".
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';
import { camera, freePort, freeUdpPort, pictures, press, recordings, runArchivon, settings, signIn, startDatabase, waitFor, watchStatus, ADMIN } from './helpers.js';
import { openBrowser } from './browser.mjs';
import { watch } from './live-viewer.js';
import { rtmpCamera, rtspCamera, webCamera } from './made-up-cameras.js';
import { originOf } from '../src/shared/camera-address.js';
import { Accounts } from '../src/shared/accounts.js';
import { loadConfig } from '../src/shared/config.js';
import { Database } from '../src/shared/database.js';
import { israelTime } from '../src/shared/israel-time.js';
import { Secrets } from '../src/shared/secrets.js';
import { Takeover } from '../src/tools/takeover-work.js';
import { Documents } from '../src/web/documents.js';

const count = Number(process.argv[2] ?? 30);
const minutes = Number(process.argv[3] ?? 10);
const viewers = Number(process.argv[4] ?? 0);
const changing = process.argv[5] === 'changes';
const mixed = process.argv[5] === 'mixed';
const withOld = process.argv[5] === 'old';
const live = process.argv[5] === 'live';
const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const after = [];
const t = { after: (fn) => after.push(fn) };
const dir = mkdtempSync(path.join(tmpdir(), 'archivon-soak-'));

const video = path.join(dir, 'soak.mp4');
await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25,noise=alls=15:allf=t', '-t', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
  '-b:v', '1M', '-minrate', '1M', '-maxrate', '1M', '-bufsize', '1M', '-x264-params', 'keyint=50:min-keyint=50:scenecut=0:nal-hrd=cbr', video], { windowsHide: true });

const sources = [];
const passwords = {};
const guests = [];                                                // the ones that are not expected to work all the time
const coming = [];
if (mixed) {
  const id = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
  const login = { user: 'cam', password: 'made-up/only' }; // clean-ok: made-up
  const add = (list, n, protocol, url, more = {}) => { list.push({ id: id(n), slug: `soak-${n}`, name: `${protocol} ${n}`, protocol, url, ...more }); if (more.user) passwords[id(n)] = login.password; };
  for (let i = 0; i < count; i += 1) {
    const kind = ['rtsp', 'http', 'hls', 'rtmp', 'udp'][i % 5];
    if (kind === 'udp') sources.push(camera(await freeUdpPort(), { slug: `soak-${i}`, name: `udp ${i}` }));
    else if (kind === 'rtsp') add(sources, i, kind, (await rtspCamera(t, video, login)).url, { user: login.user, transport: i % 2 ? 'udp' : 'tcp' });
    else if (kind === 'rtmp') add(sources, i, kind, (await rtmpCamera(t, video)).url);
    else { const c = await webCamera(t, video, { ...login, hls: kind === 'hls' }); add(sources, i, kind, kind === 'hls' ? c.playlistUrl : c.url, { user: login.user }); }
  }
  for (let i = 0; i < 6; i += 1) {
    const c = i % 2 ? await webCamera(t, video, login) : await rtspCamera(t, video, login);
    add(guests, 900 + i, i % 2 ? 'http' : 'rtsp', c.url, { user: login.user });
    if (i < 3) passwords[id(900 + i)] = 'wrong'; else coming.push(c);
  }
}
if (!mixed) for (let i = 0; i < count; i += 1) {
  const n = String(i + 1).padStart(2, '0');
  sources.push(camera(await freeUdpPort(), { slug: `soak-${n}`, name: `מצלמה ${n}`, ...(i % 2 ? {} : { protocol: 'udp-multicast', address: `233.252.0.${100 + i}`, networkCard: '127.0.0.1' }) }));
}
const senders = sources.filter((s) => s.address).map((s) => spawn('ffmpeg', ['-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', video, '-c', 'copy', '-f', 'mpegts',
  `udp://${s.address}:${s.port}?pkt_size=1316${s.protocol === 'udp-multicast' ? '&localaddr=127.0.0.1&ttl=0' : ''}`], { windowsHide: true, stdio: 'ignore' }));
writeFileSync(path.join(dir, 'sources.json'), JSON.stringify([...sources, ...guests]));
const secrets = new Secrets(dir);
await secrets.change(Object.fromEntries(Object.entries(passwords).map(([id, password]) => [id, { origin: originOf([...sources, ...guests].find((s) => s.id === id).url), password }])));
const root = path.join(dir, 'recordings');
writeFileSync(path.join(dir, 'locations.json'), JSON.stringify([{ id: '00000000-0000-4000-8000-00000000000a', name: 'Soak', root, default: true }]));
const db = await startDatabase(t);
const port = await freePort();
// HTTPS=1: everybody watches over HTTPS, as from other computers.
const network = process.env.HTTPS ? { host: '127.0.0.1', port: await freePort(), names: ['127.0.0.1'], certificate: 'own' } : null;
const base = network ? `https://127.0.0.1:${network.port}/` : `http://127.0.0.1:${port}/`;
const file = path.join(dir, 'app.json');
writeFileSync(file, JSON.stringify({ ...settings({ web: { port, ...(network ? { network } : {}) } }), database: { uri: db.uri('soak') }, ...(live ? { live: { freeMemory: 1, share: 95 } } : {}) }));
const app = runArchivon(t, file);
if (network) {
  const authority = path.join(dir, 'certificate', 'authority.crt');
  await waitFor('the certificate', () => existsSync(authority) && existsSync(path.join(dir, 'certificate', 'server.crt')));
  tls.setDefaultCACertificates([readFileSync(authority, 'utf8')]);
}
const health = await watchStatus(base, db.uri('soak'));

const begun = Date.now();
await waitFor('all cameras to record', async () => {
  const list = ((await health())?.recording.cameras ?? []).filter((c) => sources.some((s) => s.id === c.id));
  return list.length === count && list.every((c) => c.state === 'healthy');
}, 180_000);
console.log(`all ${count} cameras record after ${((Date.now() - begun) / 1000).toFixed(0)} s`);

// --- people who watch an hour of older recordings, each with a session of their own, at different speeds
const RATES = [1, 1, 1, 1, 1, 1, 2, 4, 8, 16];
const watching = { stop: false, files: 0, bytes: 0, slowest: 0, late: 0, errors: [] };
async function prepareHour() {
  const t0 = Math.floor(Date.now() / 60_000) * 60_000 - 26 * 3_600_000;
  const minute = path.join(dir, 'minute.ts');
  await run('ffmpeg', ['-loglevel', 'error', '-stream_loop', '-1', '-i', video, '-t', '60', '-c', 'copy', '-f', 'mpegts', minute], { windowsHide: true });
  mkdirSync(path.join(root, 'old'), { recursive: true });
  const client = new MongoClient(db.uri('soak'));
  await client.db().collection('sources').insertOne({ _id: 'old', slug: 'old', name: 'Older recordings', groups: [] });
  const entries = Array.from({ length: 60 }, (_, i) => {
    copyFileSync(minute, path.join(root, 'old', `${i}.ts`));
    return { origin: `old/${i}`, sourceId: 'old', slug: 'old', state: 'stored', startUtc: new Date(t0 + i * 60_000), endUtc: new Date(t0 + (i + 1) * 60_000), durationMs: 60_000, size: statSync(minute).size, enteredAt: new Date(t0), localDate: 'old', locationId: '00000000-0000-4000-8000-00000000000a', folder: 'old', relPath: `old/${i}.ts` };
  });
  await client.db().collection('recordings').insertMany(entries);
  await client.close();
  return t0;
}
async function view(t0, n) {
  const url = base;
  const cookie = await signIn(url, ADMIN);
  const get = async (p) => { const res = await fetch(url + p, { headers: { cookie } }); if (!res.ok) throw new Error(`${p.slice(0, 20)}: ${res.status}`); return res; };
  const live = new AbortController();
  fetch(`${url}api/status/live`, { headers: { cookie }, signal: live.signal }).then(async (res) => { for await (const c of res.body) void c; }).catch(() => {});
  const rate = RATES[n % RATES.length];
  while (!watching.stop) {
    const q = `camera=old&from=${t0}&to=${t0 + 3_600_000}`;
    const { asOf } = await (await get(`api/recordings?${q}`)).json();
    const ids = [...(await (await get(`api/playlist.m3u8?${q}&asOf=${asOf}`)).text()).matchAll(/segment\/\S+/g)].map((m) => m[0]);
    const begin = Date.now();
    for (const [i, id] of ids.entries()) {
      if (watching.stop) break;
      // A player loads one file ahead. Each file must be there before the one before it has been played.
      const due = begin + 3_000 + (i * 60_000) / rate;
      const early = due - 60_000 / rate - Date.now();
      if (early > 0) await wait(Math.min(early, 500 + Math.random() * 200));
      while (due - 60_000 / rate > Date.now() && !watching.stop) await wait(200);
      const s = Date.now();
      const { length } = await (await get(`api/${id}`)).arrayBuffer().then((b) => ({ length: b.byteLength }));
      const ms = Date.now() - s;
      watching.files += 1; watching.bytes += length; watching.slowest = Math.max(watching.slowest, ms);
      if (Date.now() > due) watching.late += 1;
      if (ms > 2000) console.log(`slow: viewer ${n} at ${rate}x waited ${ms} ms, ${((Date.now() - begun) / 1000).toFixed(0)} s after the start`);
    }
  }
  live.abort();
}
// --- people who watch live. What they see is checked after every change of the layout.
const seen = { changes: 0, frozen: 0, vanished: 0, empty: 0, full: 0, slowest: 0, bytes: 0, chrome: [], errors: [] };
const some = (list, n) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]);
async function viewLive(n) {
  const cookie = await signIn(base, ADMIN);
  const all = sources.map((c) => c.id);
  while (!watching.stop) {
    const v = await watch({ after() {} }, base, cookie);
    for (let i = 0; i < 12 && !watching.stop && !v.ended; i += 1) {
      const ids = some(all, [1, 4, 6, 9, 16][Math.floor(Math.random() * 5)]);
      const from = Date.now();
      await v.wish(ids, { turn: i + 1 });
      seen.changes += 1;
      while (Date.now() - from < 10_000 && v.alive().filter((id) => ids.includes(id)).length < ids.length) await wait(100);
      const missing = ids.length - v.alive().filter((id) => ids.includes(id)).length;
      if (v.full.size) seen.full += 1; else if (missing) { seen.empty += 1; console.log(`viewer ${n}: ${missing} of ${ids.length} pictures did not come`); } else seen.slowest = Math.max(seen.slowest, Date.now() - from);
      // One that stays for hours must not collect everything it was told.
      v.news.length = 0; v.streams.clear();
      await wait(2_000 + Math.random() * 12_000);
      if (Math.random() < 0.05) { v.hold(); seen.frozen += 1; await wait(20_000); break; }
    }
    seen.bytes += v.bytes; seen.vanished += 1;
    await v.close();
  }
}
async function viewChrome() {
  const b = await openBrowser('Chrome', (x) => after.push(() => x.close()));
  await b.go(base);
  await b.until('the login', "!!document.querySelector('input[name=username]')");
  const post = (where, body) => b.evaluate(`fetch('api/${where}', { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`);
  await post('sign-in', ADMIN);
  await post('live/layouts/last', { kind: '9', boxes: sources.slice(0, 9).map((c) => c.id), layout: null });
  await b.go(`${base}live`);
  await b.until('the page', "document.querySelectorAll('.kinds button').length === 5");
  const state = () => b.evaluate("({ boxes: document.querySelectorAll('.box[data-camera]').length, live: [...document.querySelectorAll('.box[data-camera]')].filter((x) => x.querySelector('video').readyState >= 2 && !x.querySelector('.mid')).length, texts: [...document.querySelectorAll('.box .mid, .box .late, .live > .notice')].map((x) => x.innerText), heap: Math.round(performance.memory.usedJSHeapSize / 1e6) })");
  for (let i = 0; !watching.stop; i += 1) {
    await b.evaluate(`[...document.querySelectorAll('.kinds button')].find((x) => x.textContent.trim() === '${['9', '1', '4', '1+5', '16'][i % 5]}').click()`);
    for (let k = 0; k < 6 && !watching.stop; k += 1) await wait(5_000);
    const x = await state();
    if (i % 20 === 0) seen.chrome.push(x.heap);
    if (x.live !== x.boxes) { seen.empty += 1; console.log(`Chrome, ${Math.round((Date.now() - begun) / 60_000)} minutes after the start: ${JSON.stringify(x)}`); }
  }
  seen.errors.push(...b.problems());
}

let people = [];
if (viewers && live) people = [...Array.from({ length: viewers }, (_, n) => viewLive(n)), viewChrome()].map((x) => x.catch((e) => seen.errors.push(e.stack)));
else if (viewers) {
  const t0 = await prepareHour();
  people = Array.from({ length: viewers }, (_, n) => view(t0, n).catch((e) => watching.errors.push(e.message)));
  await waitFor('everybody to watch', () => watching.files >= viewers || watching.errors.length);
}

/** Processor seconds and memory of these programs. */
async function usage(pids) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${pids.join(',')} | ForEach-Object { "$($_.Id) $($_.TotalProcessorTime.TotalSeconds) $($_.WorkingSet64) $($_.PrivateMemorySize64)" }`], { windowsHide: true });
  return stdout.trim().split(/\r?\n/).map((l) => l.replace(',', '.').split(' ').map(Number)).reduce((a, [, c, w, p]) => ({ cpu: a.cpu + c, workingMB: a.workingMB + w / 1e6, privateMB: a.privateMB + p / 1e6 }), { cpu: 0, workingMB: 0, privateMB: 0 });
}
const h = await health();
const ffmpegs = h.recording.cameras.filter((c) => sources.some((s) => s.id === c.id)).map((c) => c.pid);
const nodes = [app.child.pid, ...h.parts.map((p) => p.pid)];
const at = Date.now();
const first = await Promise.all([usage(ffmpegs), usage(nodes)]);
const bad = new Set();
let mostWaiting = 0;
let oldest = 0;
const changes = { stop: false, done: 0, errors: [] };
async function change() {
  const url = base;
  const cookie = await signIn(url, ADMIN);
  const ask = async (p, body) => {
    const r = await fetch(url + p, body ? { method: 'POST', headers: { cookie, 'x-archivon': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { cookie } });
    const answer = await r.json();
    if (!r.ok) throw new Error(`${p}: ${JSON.stringify(answer)}`);
    return answer;
  };
  for (let i = 0; !changes.stop; i += 1) {
    const extra = { name: `Extra ${i}`, slug: `extra-${i}`, protocol: 'udp-unicast', address: '127.0.0.1', port: await freeUdpPort(), groups: [] };
    const { id, version } = await ask('api/sources/save', { version: (await ask('api/sources')).version, camera: extra });
    await wait(4000);
    const next = await ask('api/sources/save', { version, camera: { ...extra, id, name: `Other ${i}`, port: await freeUdpPort() } });
    await wait(5000);
    await ask('api/sources/restart', { id }).catch((e) => { if (!e.message.includes('not-recording')) throw e; });
    await wait(3000);
    await ask('api/sources/remove', { id, version: next.version });
    changes.done += 3;
    await wait(1000);
  }
}
/** Cameras that are switched off and on again all the time. */
async function comeAndGo() {
  while (!changes.stop) {
    for (const c of coming) await c.away();
    await wait(15_000);
    for (const c of coming) await c.back();
    await wait(20_000);
    changes.done += coming.length;
  }
}
/** Takes over 3000 made-up files of the old system while everything else goes on. */
async function takeOver() {
  const old = path.join(dir, 'old-archive');
  const clip = path.join(dir, 'clip.mp4');
  await run('ffmpeg', ['-loglevel', 'error', '-i', video, '-t', '2', '-c', 'copy', clip], { windowsHide: true });
  const from = Date.parse('2026-07-01T00:00:00Z');
  for (let i = 0; i < 3000; i += 1) {
    const name = `gate${i % 5}`;
    const start = from + i * 60_000;
    const to = path.join(old, name, `${name}_${israelTime(start).stamp.replace('T', '_').slice(0, 15)}.mp4`);
    if (i < 5) mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(clip, to);
    utimesSync(to, new Date(start + 2000), new Date(start + 2000));
    if (i % 50 === 0) await wait(1);
  }
  const config = loadConfig(file);
  const oldDb = new Database(config.database.uri);
  const work = new Takeover({ db: oldDb, accounts: new Accounts(oldDb), documents: new Documents({ db: oldDb, config }), config });
  const begin = Date.now();
  const done = await work.apply(await work.look({ recordings: old }));
  const entered = Date.now();
  let left = done.recordings;
  while (left && !changes.stop) { await wait(1000); left = await oldDb.recordings.countDocuments({ unchecked: true }); }
  console.log(`old system: ${done.recordings} files entered in ${((entered - begin) / 1000).toFixed(1)} s, ${done.recordings - left} of them checked in ${((Date.now() - entered) / 1000).toFixed(0)} s`);
  await oldDb.close();
}
const changer = withOld ? takeOver().catch((e) => changes.errors.push(e.stack)) : mixed ? comeAndGo().catch((e) => changes.errors.push(e.message)) : changing ? change().catch((e) => changes.errors.push(e.message)) : null;
const own = new Set(sources.map((s) => s.id));
let told0 = Date.now();
while (Date.now() - at < minutes * 60_000) {
  await wait(5000);
  if (live && Date.now() - told0 > 600_000) { told0 = Date.now(); console.log(`${Math.round((Date.now() - at) / 60_000)} minutes: own programs ${(await usage(nodes)).privateMB.toFixed(0)} MB, Chrome ${seen.chrome.at(-1)} MB, ${seen.changes} changes, states: ${[...bad].join(', ') || 'all healthy'}`); }
  const now = await health();
  for (const c of now?.recording.cameras.filter((x) => own.has(x.id)) ?? []) {
    if (c.state !== 'healthy') bad.add(`${c.name} ${c.state}`);
    if (!ffmpegs.includes(c.pid)) bad.add(`${c.name} has another FFmpeg`);
  }
  if (!now) bad.add('no answer from the page');
  for (const l of now?.storage.locations ?? []) if (l.state !== 'ok') bad.add(`storage ${l.state}`);
  for (const p of now?.storage.problems ?? []) bad.add(p);
  mostWaiting = Math.max(mostWaiting, now?.storage.waiting?.files ?? 0);
  oldest = Math.max(oldest, now?.storage.waiting?.oldestMs ?? 0);
}
const last = await Promise.all([usage(ffmpegs), usage(nodes)]);
const seconds = (Date.now() - at) / 1000;
watching.stop = true;
changes.stop = true;
await changer;
if (withOld) console.log(`errors of the takeover: ${changes.errors.join(', ') || 'none'}`);
if (mixed) {
  const cookie = await signIn(base, ADMIN);
  const { alerts } = await (await fetch(`${base}api/alerts`, { headers: { cookie } })).json();
  console.log(`alerts: ${alerts.map((a) => `${a.rule} (${a.cameras?.map((c) => `${c.name}: ${c.detail}`).join(', ') ?? a.name ?? ''})`).join('; ') || 'none'}`);
}
if (mixed) console.log(`${changes.done} times a camera went away and came back; the others say: ${(await health())?.recording.cameras.filter((c) => !own.has(c.id)).map((c) => c.cause ?? c.state).join(', ')}`);
if (changing) console.log(`${changes.done} changes to other cameras, errors: ${changes.errors.join(', ') || 'none'}`);
await Promise.all(people);
if (live) console.log(`${viewers} live viewers: ${seen.changes} changes of the layout, ${seen.frozen} froze, ${seen.vanished} windows closed, ${((seen.bytes * 8) / 1e6 / seconds).toFixed(0)} Mbps; a layout was complete after at most ${seen.slowest} ms, ${seen.empty} were not, ${seen.full} times there was no room; memory of Chrome: ${seen.chrome.join(', ')} MB; errors: ${seen.errors.join('\n') || 'none'}`);
else if (viewers) console.log(`${viewers} viewers loaded ${watching.files} files, ${((watching.bytes * 8) / 1e6 / seconds).toFixed(0)} Mbps; the slowest file took ${watching.slowest} ms, ${watching.late} came too late, errors: ${watching.errors.join(', ') || 'none'}`);
const percent = (i) => ((last[i].cpu - first[i].cpu) / seconds) * 100;
console.log(`FFmpeg: ${percent(0).toFixed(1)} % of one core for all, ${(last[0].privateMB / count).toFixed(0)} MB private and ${(last[0].workingMB / count).toFixed(0)} MB working memory each`);
console.log(`Archivon's own programs: ${percent(1).toFixed(1)} % of one core, ${last[1].privateMB.toFixed(0)} MB (at the start ${first[1].privateMB.toFixed(0)} MB); this computer has ${cpus().length} cores`);
console.log(`states other than healthy: ${[...bad].join(', ') || 'none'}; at most ${mostWaiting} files waiting, the oldest for ${(oldest / 1000).toFixed(0)} s`);

const stopAt = Date.now();
await press('break', app.child.pid);
console.log(`stopped with code ${await app.ended} after ${((Date.now() - stopAt) / 1000).toFixed(1)} s`);
for (const s of senders) s.kill();

const client = new MongoClient(db.uri('soak'));
const entries = await client.db().collection('recordings').find({ sourceId: { $ne: 'old' }, container: { $ne: 'mp4' } }).toArray();
await client.close();
const told = entries.filter((e) => own.has(e.sourceId)).map((e) => ({ slug: e.slug, startMs: e.startUtc.getTime(), endMs: e.endUtc.getTime(), file: path.join(root, e.relPath ?? 'not moved') }));
console.log(`entries: ${entries.length}, stored: ${entries.filter((e) => e.state === 'stored' && !e.work).length}, left in the working folder: ${recordings(path.join(dir, 'work')).length}`);
let files = 0; let worstGap = 0; let worstLength = 0; let shortest = Infinity; let worstMissing = 0;
for (const s of sources) {
  const mine = told.filter((f) => f.slug === s.slug).sort((a, b) => a.startMs - b.startMs);
  const disk = recordings(path.join(root, s.slug));
  if (disk.length !== mine.length) console.log(`${s.slug}: ${disk.length} files, but ${mine.length} entered`);
  let seen = 0;
  const counts = await Promise.all(mine.map((f) => pictures(f.file)));
  for (const [i, f] of mine.entries()) {
    const frames = counts[i];
    files += 1; seen += frames / 25;
    worstLength = Math.max(worstLength, Math.abs(frames / 25 - (f.endMs - f.startMs) / 1000));
    if (i) worstGap = Math.max(worstGap, Math.abs(f.startMs - mine[i - 1].endMs) / 1000);
  }
  const span = (mine.at(-1).endMs - mine[0].startMs) / 1000;
  shortest = Math.min(shortest, span);
  worstMissing = Math.max(worstMissing, Math.abs(span - seen));
}
const bytes = recordings(root).reduce((a, f) => a + statSync(f).size, 0);
console.log(`${files} files, ${(bytes / 1e9).toFixed(2)} GB, at least ${(shortest / 60).toFixed(1)} minutes per camera`);
console.log(`largest gap between two files ${worstGap.toFixed(2)} s, largest difference between pictures and entered time ${worstLength.toFixed(2)} s per file, ${worstMissing.toFixed(2)} s in total`);
for (const fn of after.reverse()) await fn();
rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
process.exit(0);
