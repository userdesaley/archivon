import { maySee } from '../shared/permissions.js';
import { Diagnostics } from './diagnostics.js';
import { SaveError } from './documents.js';
import { statusFor } from './status.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOT_YET = 2 * MINUTE;                                       // a file is entered only after it is finished
const LONGEST_FILE = 10 * MINUTE;

/** How much of the last hour was recorded, for each camera: Map id -> ms. */
async function recordedIn(db, ids, from, to) {
  const list = await db.recordings.aggregate([
    { $match: { sourceId: { $in: ids }, startUtc: { $gt: new Date(from - LONGEST_FILE), $lt: new Date(to) }, endUtc: { $gt: new Date(from) }, state: { $in: ['indexed', 'stored'] } } },
    { $group: { _id: '$sourceId', ms: { $sum: { $subtract: [{ $min: ['$endUtc', new Date(to)] }, { $max: ['$startUtc', new Date(from)] }] } }, files: { $sum: 1 } } },
  ]).toArray();
  return new Map(list.map((x) => [x._id, { ms: Math.max(0, x.ms), files: x.files }]));
}

/** The addresses for the overview, one camera, and diagnostics. */
export function overviewRoutes(c, { change, read }) {
  const { accounts, documents, db, ask } = c;
  const diagnostics = new Diagnostics(c);
  let hour = null;                                               // the same for all users, so it is calculated once for all of them

  async function lastHour() {
    const now = Date.now();
    if (hour && now - hour.at < 20_000) return hour.value;
    hour = { at: now, value: (async () => {
      const [from, to] = [now - NOT_YET - HOUR, now - NOT_YET];
      const cameras = (await documents.read('cameras')).value.filter((x) => x.enabled);
      const recorded = await recordedIn(db, cameras.map((x) => x.id), from, to);
      const list = await Promise.all(cameras.map(async (x) => {
        const { ms = 0, files = 0 } = recorded.get(x.id) ?? {};
        let expected = HOUR;
        if (ms < 0.98 * HOUR) {
          // A camera that began during this hour can't have recorded all of it.
          const first = await db.recordings.findOne({ sourceId: x.id }, { sort: { startUtc: 1 }, projection: { startUtc: 1 } });
          expected = first ? Math.max(0, Math.min(HOUR, to - first.startUtc.getTime())) : null;
        }
        return { id: x.id, groups: x.groups, files, minutes: ms / MINUTE, expected: expected === null ? null : expected / MINUTE };
      }));
      return { from, to, cameras: list };
    })() };
    hour.value.catch(() => { hour = null; });
    return hour.value;
  }

  return [
    read('/api/overview', 'health.view', async ({ user }) => {
      const { from, to, cameras } = await lastHour();
      return { hour: { from, to, cameras: cameras.filter((x) => maySee(user.groups, x.groups)).map(({ groups: _, ...x }) => { void _; return x; }) } };
    }),
    read('/api/sources/details', 'health.view', async ({ user, query }) => {
      const source = (await documents.read('cameras')).value.find((x) => x.id === query.id);
      if (!source || !maySee(user.groups, source.groups)) throw new SaveError(404, 'not-found');
      const since = new Date(Date.now() - 24 * HOUR);
      const [past, last, day, hours] = await Promise.all([
        ask('recorder', 'camera-past', { id: source.id }).catch(() => null),
        db.recordings.findOne({ sourceId: source.id, state: { $in: ['indexed', 'stored'] } }, { sort: { startUtc: -1 }, projection: { startUtc: 1, endUtc: 1, size: 1, video: 1, hasAudio: 1 } }),
        db.recordings.aggregate([{ $match: { sourceId: source.id, startUtc: { $gte: since } } }, { $group: { _id: '$state', files: { $sum: 1 }, ms: { $sum: { $subtract: ['$endUtc', '$startUtc'] } }, bytes: { $sum: '$size' } } }]).toArray(),
        lastHour(),
      ]);
      const of = (...states) => day.filter((x) => states.includes(x._id)).reduce((a, x) => ({ files: a.files + x.files, ms: a.ms + x.ms, bytes: a.bytes + x.bytes }), { files: 0, ms: 0, bytes: 0 });
      const { address, port, networkCard, url, secretEnd, ...open } = source;
      return {
        camera: user.permissions.includes('sources.view') ? { ...open, address, port, networkCard, url, secretEnd } : { id: open.id, name: open.name, protocol: open.protocol, enabled: open.enabled, groups: open.groups },
        status: statusFor(user, c.getState()).recording.cameras.find((x) => x.id === source.id) ?? null,
        past, hour: hours.cameras.find((x) => x.id === source.id) ?? null,
        last: last && { start: last.startUtc, end: last.endUtc, size: last.size, audio: last.hasAudio ?? false, ...last.video },
        day: { playable: of('indexed', 'stored'), damaged: of('quarantined').files, deleted: of('missing').files },
      };
    }),
    read('/api/diagnostics', 'system.diagnostics', async ({ user }) => ({ parts: statusFor(user, c.getState()).parts, versions: await diagnostics.versions(), logs: await diagnostics.names(user) })),
    read('/api/diagnostics/log', 'system.diagnostics', async ({ user, query }) => {
      const lines = await diagnostics.log(user, query.name);
      if (!lines) throw new SaveError(404, 'not-found');
      return { lines };
    }),
    change('/api/diagnostics/restart', 'system.restart', async ({ part }, who) => {
      if (typeof part !== 'string') throw new SaveError(400, 'bad-request');
      // First the note: after restarting the web server nobody could write it any more.
      await accounts.audit({ ...who, action: 'part-restarted', detail: { part: part.slice(0, 20) } });
      await ask('supervisor', 'restart-part', { part });
    }),
    { method: 'get', path: '/api/diagnostics/report', access: 'system.diagnostics', async handle(req, res) {
      if (req.user.groups !== null) throw new SaveError(403, 'not-allowed');
      const all = { ...req.user, permissions: [...req.user.permissions, 'storage.view'] };
      const text = await diagnostics.report(statusFor(all, c.getState()));
      await accounts.audit({ userId: req.user.id, username: req.user.username, ip: c.ip(req), action: 'report-downloaded' });
      res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="archivon-report-${new Date().toISOString().slice(0, 10)}.txt"` });
      res.send(text);
    } },
  ];
}
