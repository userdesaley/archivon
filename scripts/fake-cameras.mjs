// Three made-up cameras for trying Archivon. They send only inside this computer.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { findFfmpeg } from '../server/src/recorder/ffmpeg.js';

const data = process.env.ARCHIVON_DEV_DATA ?? path.resolve(import.meta.dirname, '..', '.dev-data');
const dir = path.join(data, 'fake-cameras');
const CAMERAS = [
  { picture: 'testsrc2=size=640x360:rate=25', source: { id: '6f1d3c52-0c55-4f0e-8a3e-1d0d8a1f0001', slug: 'fake-gate', name: 'שער (הדגמה)', protocol: 'udp-multicast', address: '233.252.0.1', port: 56100, networkCard: '127.0.0.1' } },
  { picture: 'smptehdbars=size=640x360:rate=25,noise=alls=10:allf=t', source: { id: '6f1d3c52-0c55-4f0e-8a3e-1d0d8a1f0002', slug: 'fake-parking', name: 'חניון (הדגמה)', protocol: 'udp-unicast', address: '127.0.0.1', port: 56101 } },
  { picture: 'mandelbrot=size=640x360:rate=25', source: { id: '6f1d3c52-0c55-4f0e-8a3e-1d0d8a1f0003', slug: 'fake-storeroom', name: 'מחסן (הדגמה)', protocol: 'udp-unicast', address: '127.0.0.1', port: 56102 } },
];

const { file: ffmpeg } = await findFfmpeg(process.env.ARCHIVON_FFMPEG_DIR ?? null);
mkdirSync(dir, { recursive: true });
await Promise.all(CAMERAS.map(async (c) => {
  c.video = path.join(dir, `${c.source.slug}.mp4`);
  if (existsSync(c.video)) return;
  console.log(`Making the video of ${c.source.slug} …`);
  await promisify(execFile)(ffmpeg, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', c.picture, '-t', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
    '-b:v', '1M', '-maxrate', '1M', '-bufsize', '1M', '-g', '50', '-f', 'mp4', `${c.video}.new`], { windowsHide: true });
  renameSync(`${c.video}.new`, c.video);
}));

const list = path.join(data, 'sources.json');
if (existsSync(list)) console.log(`${list} exists and was left as it is.`);
else {
  writeFileSync(list, `${JSON.stringify(CAMERAS.map((c) => c.source), null, 2)}\n`);
  console.log(`Wrote the three cameras to ${list}`);
}

function toggle(c) {
  if (c.child) {
    c.child.kill();
    c.child = null;
    return;
  }
  const { address, port, protocol } = c.source;
  const only = protocol === 'udp-multicast' ? '&localaddr=127.0.0.1&ttl=0' : '';
  const child = spawn(ffmpeg, ['-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', c.video, '-c', 'copy', '-f', 'mpegts', `udp://${address}:${port}?pkt_size=1316${only}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  child.on('exit', () => { if (c.child === child) { c.child = null; show(); } });
  c.child = child;
}
function show() {
  console.log(CAMERAS.map((c, i) => `${i + 1} ${c.source.slug}: ${c.child ? 'sending' : 'STOPPED'}`).join('   '));
}

CAMERAS.forEach(toggle);
show();
console.log('Type 1, 2 or 3 and Enter to stop or start a camera. Ctrl+C ends all.');
createInterface({ input: process.stdin }).on('line', (line) => {
  const c = CAMERAS[Number(line.trim()) - 1];
  if (c) { toggle(c); show(); }
});
