import { maySee } from '../shared/permissions.js';

const HOUR = 3_600_000;
const LONGEST_FILE_MS = 10 * 60_000;                              // files are about a minute; this bounds the search
const KINDS = { indexed: 'ok', stored: 'ok', quarantined: 'damaged', missing: 'deleted' };

/** Finds recordings for a user. A camera outside the user's groups is treated like one that does not exist. */
export class Recordings {
  #db;

  constructor(db) { this.#db = db; }

  /** Every camera that was ever recorded and that this user may see. */
  async cameras(user) {
    const all = await this.#db.sources.find().toArray();
    return all.filter((s) => maySee(user.groups, s.groups)).map((s) => ({ id: s._id, name: s.name }));
  }

  /** {id, name}, or null */
  async camera(user, id) {
    if (typeof id !== 'string') return null;
    const s = await this.#db.sources.findOne({ _id: id });
    return s && maySee(user.groups, s.groups) ? { id: s._id, name: s.name } : null;
  }

  /**
   * The files of a range, oldest first. The timeline and the playlist both come from here, so they always agree:
   * `asOf` leaves out what was entered after the search.
   */
  async find(cameraId, from, to, asOf) {
    const entries = await this.#db.recordings.find({
      sourceId: cameraId, startUtc: { $gt: new Date(from - LONGEST_FILE_MS), $lt: new Date(to) }, endUtc: { $gt: new Date(from) }, enteredAt: { $lte: new Date(asOf) },
    }, { projection: { state: 1, startUtc: 1, endUtc: 1, durationMs: 1, size: 1, video: 1, hasAudio: 1 } }).sort({ startUtc: 1 }).toArray();
    return entries.filter((e) => KINDS[e.state]).map((e) => ({
      id: e._id.toHexString(), kind: KINDS[e.state], start: e.startUtc.getTime(), end: e.endUtc.getTime(),
      ms: e.durationMs ?? null, size: e.size, audio: e.hasAudio ?? false, codec: e.video?.codec ?? null, width: e.video?.width ?? null, height: e.video?.height ?? null,
    }));
  }
}

/** Checks the range of a request. A day has 25 hours when the clock goes back. */
export function readRange({ from, to }) {
  const [a, b] = [Number(from), Number(to)];
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b <= a || b > 8.64e15) return { error: 'bad-request' };
  if (b - a > 25 * HOUR) return { error: 'range-long' };
  return { from: a, to: b };
}

/** An HLS playlist. Each file has timestamps of its own, so a discontinuity stands before every one. */
export function playlist(segments, skip = new Set()) {
  const list = segments.filter((s) => s.kind === 'ok' && !skip.has(s.id));
  const longest = Math.max(1, ...list.map((s) => Math.ceil(s.ms / 1000)));
  return [
    '#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${longest}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD',
    ...list.flatMap((s) => ['#EXT-X-DISCONTINUITY', `#EXT-X-PROGRAM-DATE-TIME:${new Date(s.start).toISOString()}`, `#EXTINF:${(s.ms / 1000).toFixed(3)},`, `segment/${s.id}.ts`]),
    '#EXT-X-ENDLIST', '',
  ].join('\n');
}
