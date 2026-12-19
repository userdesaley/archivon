import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The file itself is bad. Any other failure says nothing about the file. */
export class BadFile extends Error {}

/**
 * Measures a recording. `behind`: everything else on this computer goes first.
 * Returns {durationMs, video: {codec, width, height, fps}, hasAudio}.
 */
export async function probe(ffprobe, file, { behind = false } = {}) {
  let out;
  try {
    const running = run(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate:format=duration', '-of', 'json', file],
      { windowsHide: true, timeout: 30_000, maxBuffer: 1 << 22 });
    if (behind) try { os.setPriority(running.child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it has already ended */ }
    ({ stdout: out } = await running);
  } catch (e) {
    // A number is the exit code of ffprobe. Otherwise it did not run at all, or it took too long.
    if (typeof e.code === 'number' && !e.killed) throw new BadFile(String(e.stderr).trim().split(/\r?\n/).at(-1).slice(0, 200) || `exit code ${e.code}`);
    throw e;
  }
  const { streams = [], format = {} } = JSON.parse(out);
  const video = streams.find((s) => s.codec_type === 'video' && s.width > 0);
  const durationMs = Math.round(Number(format.duration) * 1000);
  if (!video) throw new BadFile('no video in the file');
  if (!(durationMs > 0)) throw new BadFile('the length can not be measured');
  const [a, b] = String(video.avg_frame_rate).split('/').map(Number);
  return {
    durationMs,
    video: { codec: video.codec_name, width: video.width, height: video.height, fps: b > 0 ? Math.round((a / b) * 100) / 100 : null },
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
  };
}
