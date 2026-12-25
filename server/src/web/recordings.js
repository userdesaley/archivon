import { maySee } from '../shared/permissions.js';

const HOUR = 3_600_000;
const LONGEST_FILE_MS = 10 * 60_000;                              // files are about a minute; this bounds the search
const KINDS = { indexed: 'ok', stored: 'ok', quarantined: 'damaged', missing: 'deleted', deleting: 'deleted', deleted: 'deleted' };

const PLAYABLE = new Set(['h264', 'hevc']);                       // the old system recorded whatever came

/**
 * While both systems recorded the same camera, each minute exists twice. The old one is left out, or it would be
 * played twice. Entries are sorted by their start.
 */
function withoutDoubles(entries) {
  if (!entries.some((e) => e.container === 'mp4')) return entries;
  const fresh = entries.filter((e) => e.container !== 'mp4' && KINDS[e.state] === 'ok').map((e) => [e.startUtc.getTime(), e.endUtc.getTime()]);
  let first = 0;
  return entries.filter((e) => {
    if (e.container !== 'mp4') return true;
    const [from, to] = [e.startUtc.getTime(), e.endUtc.getTime()];
    while (first < fresh.length && fresh[first][1] < from - LONGEST_FILE_MS) first += 1;
    let covered = 0;
    for (let i = first; i < fresh.length && fresh[i][0] < to; i += 1) covered += Math.max(0, Math.min(to, fresh[i][1]) - Math.max(from, fresh[i][0]));
    return covered <= (to - from) / 2;
  });
}

/** Finds recordings for a user. A camera outside the user's groups is treated like one that does not exist. */
export class Recordings {
  #db; #documents;

  constructor(db, documents = null) { this.#db = db; this.#documents = documents; }

  /**
   * The cameras whose recordings this user may search. The database learns a new name a little later, so names come from
   * the list itself. A camera that was removed stays, marked, for as long as it has recordings.
   */
  async cameras(user) {
    const seen = (await this.#db.sources.find().toArray()).filter((s) => maySee(user.groups, s.groups));
    const list = await this.#documents?.read('cameras');
    // Without a list that can be read, nothing is known about removed ones.
    if (!list || list.broken || list.version === 'none') return seen.map((s) => ({ id: s._id, name: s.name }));
    const names = new Map(list.value.map((x) => [x.id, x.name]));
    const found = await Promise.all(seen.map(async (s) => {
      if (names.has(s._id)) return { id: s._id, name: names.get(s._id) };
      const one = await this.#db.recordings.findOne({ sourceId: s._id, state: { $in: ['indexed', 'stored'] } }, { projection: { _id: 1 }, sort: { startUtc: -1 } });
      return one && { id: s._id, name: s.name, removed: true };
    }));
    return found.filter(Boolean);
  }

  /** {id, name}, or null */
  async camera(user, id) {
    if (typeof id !== 'string') return null;
    const s = await this.#db.sources.findOne({ _id: id });
    return s && maySee(user.groups, s.groups) ? { id: s._id, name: s.name } : null;
  }

  /** The entries of a range as they are in the database, for deleting. */
  entries(cameraId, from, to) {
    return this.#db.recordings.find({ sourceId: cameraId, startUtc: { $gt: new Date(from - LONGEST_FILE_MS), $lt: new Date(to) }, endUtc: { $gt: new Date(from) } },
      { projection: { state: 1, startUtc: 1, endUtc: 1, size: 1, work: 1, keep: 1, locationId: 1, relPath: 1 } }).sort({ startUtc: 1 }).toArray();
  }

  /**
   * The files of a range, oldest first. The timeline and the playlist both come from here, so they always agree:
   * `asOf` leaves out what was entered after the search.
   */
  async find(cameraId, from, to, asOf) {
    const entries = await this.#db.recordings.find({
      sourceId: cameraId, startUtc: { $gt: new Date(from - LONGEST_FILE_MS), $lt: new Date(to) }, endUtc: { $gt: new Date(from) }, enteredAt: { $lte: new Date(asOf) },
    }, { projection: { state: 1, startUtc: 1, endUtc: 1, durationMs: 1, size: 1, video: 1, hasAudio: 1, container: 1 } }).sort({ startUtc: 1 }).toArray();
    return withoutDoubles(entries.filter((e) => KINDS[e.state])).map((e) => ({
      id: e._id.toHexString(), kind: KINDS[e.state] === 'ok' && !PLAYABLE.has(e.video?.codec ?? 'h264') ? 'foreign' : KINDS[e.state], start: e.startUtc.getTime(), end: e.endUtc.getTime(),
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
