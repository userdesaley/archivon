// A long run with many made-up cameras: node test/soak.mjs [cameras] [minutes]
// Checks that no minute is missing in the storage folder, and measures what Archivon costs. Not part of "npm test".
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';
import { camera, freePort, freeUdpPort, pictures, press, recordings, runArchivon, settings, startDatabase, waitFor } from './helpers.js';

const count = Number(process.argv[2] ?? 30);
const minutes = Number(process.argv[3] ?? 10);
const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const after = [];
const t = { after: (fn) => after.push(fn) };
const dir = mkdtempSync(path.join(tmpdir(), 'archivon-soak-'));

const video = path.join(dir, 'soak.mp4');
await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25,noise=alls=15:allf=t', '-t', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
  '-b:v', '1M', '-minrate', '1M', '-maxrate', '1M', '-bufsize', '1M', '-x264-params', 'keyint=50:min-keyint=50:scenecut=0:nal-hrd=cbr', video], { windowsHide: true });

const sources = [];
for (let i = 0; i < count; i += 1) {
  const n = String(i + 1).padStart(2, '0');
  sources.push(camera(await freeUdpPort(), { slug: `soak-${n}`, name: `מצלמה ${n}`, ...(i % 2 ? {} : { protocol: 'udp-multicast', address: `233.252.0.${100 + i}`, networkCard: '127.0.0.1' }) }));
}
const senders = sources.map((s) => spawn('ffmpeg', ['-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', video, '-c', 'copy', '-f', 'mpegts',
  `udp://${s.address}:${s.port}?pkt_size=1316${s.protocol === 'udp-multicast' ? '&localaddr=127.0.0.1&ttl=0' : ''}`], { windowsHide: true, stdio: 'ignore' }));
writeFileSync(path.join(dir, 'sources.json'), JSON.stringify(sources));
const root = path.join(dir, 'recordings');
writeFileSync(path.join(dir, 'locations.json'), JSON.stringify([{ id: '00000000-0000-4000-8000-00000000000a', name: 'Soak', root, default: true }]));
const db = await startDatabase(t);
const port = await freePort();
const file = path.join(dir, 'app.json');
writeFileSync(file, JSON.stringify({ ...settings({ web: { port } }), database: { uri: db.uri('soak') } }));
const app = runArchivon(t, file);
const health = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/health`)).json(); } catch { return null; } };

const begun = Date.now();
await waitFor('all cameras to record', async () => {
  const list = (await health())?.recording.cameras ?? [];
  return list.length === count && list.every((c) => c.state === 'healthy');
}, 180_000);
console.log(`all ${count} cameras record after ${((Date.now() - begun) / 1000).toFixed(0)} s`);

/** Processor seconds and memory of these programs. */
async function usage(pids) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${pids.join(',')} | ForEach-Object { "$($_.Id) $($_.TotalProcessorTime.TotalSeconds) $($_.WorkingSet64) $($_.PrivateMemorySize64)" }`], { windowsHide: true });
  return stdout.trim().split(/\r?\n/).map((l) => l.replace(',', '.').split(' ').map(Number)).reduce((a, [, c, w, p]) => ({ cpu: a.cpu + c, workingMB: a.workingMB + w / 1e6, privateMB: a.privateMB + p / 1e6 }), { cpu: 0, workingMB: 0, privateMB: 0 });
}
const h = await health();
const ffmpegs = h.recording.cameras.map((c) => c.pid);
const nodes = [app.child.pid, ...h.parts.map((p) => p.pid)];
const at = Date.now();
const first = await Promise.all([usage(ffmpegs), usage(nodes)]);
const bad = new Set();
let mostWaiting = 0;
let oldest = 0;
while (Date.now() - at < minutes * 60_000) {
  await wait(5000);
  const now = await health();
  for (const c of now?.recording.cameras ?? []) if (c.state !== 'healthy') bad.add(`${c.slug} ${c.state}`);
  if (!now) bad.add('no answer from the page');
  for (const l of now?.storage.locations ?? []) if (l.state !== 'ok') bad.add(`storage ${l.state}`);
  for (const p of now?.storage.problems ?? []) bad.add(p);
  mostWaiting = Math.max(mostWaiting, now?.storage.waiting?.files ?? 0);
  oldest = Math.max(oldest, now?.storage.waiting?.oldestMs ?? 0);
}
const last = await Promise.all([usage(ffmpegs), usage(nodes)]);
const seconds = (Date.now() - at) / 1000;
const percent = (i) => ((last[i].cpu - first[i].cpu) / seconds) * 100;
console.log(`FFmpeg: ${percent(0).toFixed(1)} % of one core for all, ${(last[0].privateMB / count).toFixed(0)} MB private and ${(last[0].workingMB / count).toFixed(0)} MB working memory each`);
console.log(`Archivon's own programs: ${percent(1).toFixed(1)} % of one core, ${last[1].privateMB.toFixed(0)} MB (at the start ${first[1].privateMB.toFixed(0)} MB); this computer has ${cpus().length} cores`);
console.log(`states other than healthy: ${[...bad].join(', ') || 'none'}; at most ${mostWaiting} files waiting, the oldest for ${(oldest / 1000).toFixed(0)} s`);

const stopAt = Date.now();
await press('break', app.child.pid);
console.log(`stopped with code ${await app.ended} after ${((Date.now() - stopAt) / 1000).toFixed(1)} s`);
for (const s of senders) s.kill();

const client = new MongoClient(db.uri('soak'));
const entries = await client.db().collection('recordings').find().toArray();
await client.close();
const told = entries.map((e) => ({ slug: e.slug, startMs: e.startUtc.getTime(), endMs: e.endUtc.getTime(), file: path.join(root, e.relPath ?? 'not moved') }));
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
