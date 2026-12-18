// Half an hour of made-up recordings with every kind of trouble in it.
// Each picture shows its own time: the grey of the upper half is the minute, the white bar in the lower half the second.
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { nameFor } from '../src/mover/location.js';
import { pool } from '../src/shared/pool.js';

const run = promisify(execFile);
const MIN = 60_000;
export const FOLDER = '00000000-0000-4000-8000-00000000000a';

export const greyOf = (minute) => 20 + minute * 7;                // 30 steps between dark and light
/** minute: what is wrong with it. All others are fine. */
const TROUBLE = { 10: 'gap', 11: 'gap', 12: 'gap', 13: 'quarantined', 18: 'missing', 19: 'garbage', 20: 'gone' };
export const GOOD = Array.from({ length: 30 }, (_, i) => i).filter((i) => !TROUBLE[i]);

/** Makes the files under `root` and their entries. Minute 0 begins at `t0`. */
export async function makeHour({ recordings, sourceId, slug, root, t0, audio = false }) {
  const size = {};
  const fileOf = (i) => path.join(root, ...nameFor({ slug, startUtc: new Date(t0 + i * MIN) }).relPath.split('/'));
  for (let i = 0; i < 30; i += 1) mkdirSync(path.dirname(fileOf(i)), { recursive: true });
  await pool(GOOD, 2, async (i) => {
    const g = greyOf(i).toString(16).padStart(2, '0');
    await run('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x${g}${g}${g}:s=320x180:r=25:d=60[a];color=c=white:s=5x90:r=25:d=60[b];[a][b]overlay=x=t*5:y=90`, ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:d=60'] : []),
      '-threads', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-x264-params', 'keyint=50:min-keyint=50:scenecut=0', '-c:a', 'aac', '-f', 'mpegts', fileOf(i)], { windowsHide: true });
  });
  for (const [i, what] of Object.entries(TROUBLE)) if (what === 'garbage') writeFileSync(fileOf(i), Buffer.alloc(300_000, 0x5a));
  const entries = [];
  for (let i = 0; i < 30; i += 1) {
    const what = TROUBLE[i];
    if (what === 'gap') continue;
    const startUtc = new Date(t0 + i * MIN);
    entries.push({
      origin: `${slug}/made-up/${t0 + i}.ts`, sourceId, slug, startUtc, endUtc: new Date(t0 + (i + 1) * MIN), durationMs: MIN, size: size[i] ?? 300_000, enteredAt: new Date(t0 + 31 * MIN),
      state: { quarantined: 'quarantined', missing: 'missing' }[what] ?? 'stored', container: 'mpegts', video: { codec: 'h264', width: 320, height: 180, fps: 25 }, hasAudio: audio, cutOff: false,
      locationId: FOLDER, ...nameFor({ slug, startUtc }),
    });
  }
  await recordings.insertMany(entries);
}
