import { maySee } from '../shared/permissions.js';
import { Diagnostics } from './diagnostics.js';
import { SaveError } from './documents.js';
import { statusFor } from './status.js';

const HOUR = 3_600_000;

/** The addresses for the overview, one camera, and diagnostics. */
export function overviewRoutes(c, { change, read }) {
  const { accounts, documents, db, ask } = c;
  const diagnostics = new Diagnostics(c);

  return [
    read('/api/overview', 'health.view', async ({ user }) => {
      const { from, to, cameras } = await c.lastHour.get();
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
        c.lastHour.get(),
      ]);
      const of = (...states) => day.filter((x) => states.includes(x._id)).reduce((a, x) => ({ files: a.files + x.files, ms: a.ms + x.ms, bytes: a.bytes + x.bytes }), { files: 0, ms: 0, bytes: 0 });
      const { address, port, networkCard, url, secretEnd, ...open } = source;
      return {
        camera: user.permissions.includes('sources.view') ? { ...open, address, port, networkCard, url, secretEnd } : { id: open.id, name: open.name, protocol: open.protocol, enabled: open.enabled, groups: open.groups },
        status: statusFor(user, c.getState()).recording.cameras.find((x) => x.id === source.id) ?? null,
        past, hour: hours.cameras.find((x) => x.id === source.id) ?? null,
        last: last && { start: last.startUtc, end: last.endUtc, size: last.size, audio: last.hasAudio ?? false, ...last.video },
        day: { playable: of('indexed', 'stored'), damaged: of('quarantined').files, deleted: of('missing', 'deleting', 'deleted').files },
      };
    }),
    read('/api/diagnostics', 'system.diagnostics', async ({ user }) => ({ parts: statusFor(user, c.getState()).parts, live: c.live.status(), versions: await diagnostics.versions(), logs: await diagnostics.names(user) })),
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
