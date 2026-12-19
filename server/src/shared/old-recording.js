// Files of the old recording system: <camera>/<camera>_YYYYMMDD_HHMMSS.mp4, named with the local time of their start.
import { momentsOf } from './israel-time.js';

const NAME = /^(.+)_(\d{8})_(\d{6})\.mp4$/;
const LONGEST = 10 * 60_000;                                      // they are about a minute long
const TOLERANCE = 60_000;

/** {camera, starts: the moments that the name can mean}, or null for another file. In October an hour exists twice. */
export function readName(name) {
  const m = NAME.exec(name);
  const starts = m ? momentsOf(m[2], m[3]) : [];
  return starts.length ? { camera: m[1], starts } : null;
}

/** The moment that the name means, judged by the true start as far as it is known. The old system kept only the second one. */
const nearest = (starts, ms) => starts.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a), starts.at(-1));

/**
 * The true time: {startMs, endMs, by}. Windows keeps the moment in which a file was finished, and that is true time.
 * `durationMs` is null while nobody has measured the file. by: 'file', or 'name' when the file was changed later,
 * for example because somebody copied it without its time.
 */
export function timesOf(starts, writtenMs, durationMs = null) {
  if (durationMs === null) {
    const start = starts.find((s) => writtenMs - s > 0 && writtenMs - s <= LONGEST);
    return start === undefined ? { startMs: starts.at(-1), endMs: starts.at(-1) + TOLERANCE, by: 'name' } : { startMs: start, endMs: writtenMs, by: 'file' };
  }
  const startMs = writtenMs - durationMs;
  const told = nearest(starts, startMs);
  if (Math.abs(told - startMs) <= TOLERANCE) return { startMs, endMs: writtenMs, by: 'file' };
  return { startMs: told, endMs: told + durationMs, by: 'name' };
}
