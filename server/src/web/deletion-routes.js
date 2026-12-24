import { amountOf, isApproved, parseDeletion, printOf } from '../shared/deletion.js';
import { maySee } from '../shared/permissions.js';
import { SaveError } from './documents.js';
import { readRange } from './recordings.js';

/** What was shown may grow a little while somebody reads it, because time goes on. */
const stillTrue = (shown, now) => Number.isSafeInteger(shown) && now <= shown + Math.max(50, shown * 0.02);

/**
 * Deleting recordings. The rules are for all cameras, so only somebody who may see all of them can change them. Every
 * change that deletes something is made in two steps: first the numbers, and then a yes to exactly these numbers.
 */
export function deletionRoutes(c, { change, read }) {
  const { accounts, documents, db, ask, recordings } = c;
  const everything = (who) => { if (who.actor.groups !== null) throw new SaveError(403, 'not-allowed'); };
  const states = () => new Map((c.getState().reports.storage?.locations ?? []).map((l) => [l.id, l]));
  const folders = async () => (await documents.read('locations')).value.filter((l) => !l.readOnly);
  const open = ({ approved: _, ...rules }) => { void _; return rules; };
  function rulesFrom(value) {
    const r = parseDeletion({ ...value, approved: undefined });
    if (r.issues) throw new SaveError(400, 'mistakes', r.issues);
    return r.rules;
  }

  /** {files, bytes, until, folders: [{id, name, files, bytes, until}], away: [names]} */
  async function preview(rules, now, only = null) {
    const now2 = states();
    const sum = { files: 0, bytes: 0, until: null, folders: [], away: [] };
    for (const l of await folders()) {
      if (only !== null && l.id !== only) continue;
      const s = now2.get(l.id);
      if (s?.state !== 'ok' || s.total === null) { sum.away.push(l.name); continue; }
      const x = await amountOf(db, l.id, rules, now, { space: { total: s.total, free: s.free }, minFreeGb: c.config.recorder.minFreeGb });
      sum.folders.push({ id: l.id, name: l.name, ...x });
      sum.files += x.files; sum.bytes += x.bytes;
      if (x.until !== null) sum.until = Math.max(sum.until ?? 0, x.until);
    }
    return sum;
  }

  /** The files of one camera in a range, sorted by what can be done with them. */
  async function byHand(user, { camera: id, from, to }) {
    const range = readRange({ from, to });
    if (range.error) throw new SaveError(400, range.error);
    const camera = await recordings.camera(user, id);
    if (!camera) throw new SaveError(404, 'not-found');
    const mine = new Set((await folders()).map((l) => l.id));
    const r = { camera, ids: [], files: 0, bytes: 0, from: null, to: null, moving: 0, stay: 0 };
    for (const e of await recordings.entries(camera.id, range.from, range.to)) {
      const [start, end] = [e.startUtc.getTime(), e.endUtc.getTime()];
      // Files begin and end within a fraction of a second of the full minute. That little bit is not meant.
      if (Math.min(end, range.to) - Math.max(start, range.from) < Math.min(1_500, end - start)) continue;
      if (['missing', 'deleting', 'deleted'].includes(e.state)) continue;
      if (e.state === 'indexed' || e.work) { r.moving += 1; continue; }
      // Recordings of the old system, damaged files that were put aside, and files that somebody has exchanged.
      if (!mine.has(e.locationId) || !e.relPath || e.keep) { r.stay += 1; continue; }
      r.ids.push(e._id); r.files += 1; r.bytes += e.size;
      r.from = Math.min(r.from ?? Infinity, start); r.to = Math.max(r.to ?? 0, end);
    }
    return r;
  }
  const shown = ({ ids: _, camera, ...r }) => { void _; return { ...r, camera: camera.name }; };

  return [
    read('/api/deletion', 'storage.view', async ({ user }) => {
      const { value, version, broken } = await documents.read('deletion');
      // By folder name. A camera that was removed and added again is there twice, and the newer name counts.
      const seen = (await db.sources.find({}, { projection: { slug: 1, name: 1, groups: 1 } }).toArray()).filter((s) => maySee(user.groups, s.groups));
      const cameras = [...new Map(seen.map((s) => [s.slug, s.name]))].map(([id, name]) => ({ id, name }));
      const known = new Set(cameras.map((x) => x.id));
      const rules = { ...open(value), cameras: Object.fromEntries(Object.entries(value.cameras).filter(([id]) => known.has(id))) };
      return { rules, version, broken, byFile: value.on && !isApproved(value), cameras: cameras.sort((a, b) => a.name.localeCompare(b.name)), mayChange: user.groups === null && user.permissions.includes('recordings.delete') };
    }),
    change('/api/deletion/preview', 'recordings.delete', async ({ rules }, who) => { everything(who); const r = rulesFrom(rules); return preview({ ...r, on: true }, Date.now()); }),
    change('/api/deletion/save', 'recordings.delete', async ({ rules, version, files }, who) => {
      everything(who);
      const next = rulesFrom(rules);
      const now = Date.now();
      let what = null;
      if (next.on) {
        what = await preview(next, now);
        if (!stillTrue(files, what.files)) throw new SaveError(409, 'numbers-changed');
        next.approved = { at: now, locations: what.folders.map((f) => f.id), print: printOf(next) };
      }
      await documents.save('deletion', version, () => next, who);
      const { on, days, freePercent, freeGb, cameras } = next;
      await accounts.audit({ ...who, action: 'deletion-changed', detail: { deletion: on, keepDays: days, freePercent, freeGb, exceptions: Object.keys(cameras).length, ...(what ? { files: what.files } : {}) } });
      return what ?? {};
    }),
    change('/api/deletion/stopped', 'recordings.delete', async ({ id }, who) => {
      everything(who);
      const { value } = await documents.read('deletion');
      return { ...await preview(value, Date.now(), String(id)), why: states().get(id)?.deletion?.why ?? null };
    }),
    change('/api/deletion/go-on', 'recordings.delete', async ({ id, files }, who) => {
      everything(who);
      const { value } = await documents.read('deletion');
      const what = await preview(value, Date.now(), String(id));
      const [folder] = what.folders;
      if (!folder) throw new SaveError(409, 'folder-not-ready');
      if (!stillTrue(files, what.files)) throw new SaveError(409, 'numbers-changed');
      const why = states().get(id)?.deletion?.why ?? null;
      await accounts.audit({ ...who, action: 'deletion-went-on', detail: { folder: folder.name, files: what.files, why } });
      await ask('mover', 'confirm-deletion', { id });
    }),

    change('/api/recordings/delete-preview', 'recordings.delete', async (range, who) => shown(await byHand(who.actor, range))),
    change('/api/recordings/delete', 'recordings.delete', async (range, who) => {
      const r = await byHand(who.actor, range);
      // Exactly what was shown, not one file more.
      if (!r.files || r.files !== range.files || r.from !== range.first || r.to !== range.last) throw new SaveError(409, 'numbers-changed');
      // First the note, so that nothing can be deleted without one.
      await accounts.audit({ ...who, action: 'recordings-deleted', detail: { camera: r.camera.name, cameraId: r.camera.id, from: new Date(r.from), to: new Date(r.to), files: r.files, gigabytes: Math.round(r.bytes / 1e7) / 100 } });
      await db.recordings.updateMany({ _id: { $in: r.ids }, state: { $in: ['stored', 'quarantined'] }, work: { $exists: false } }, [{ $set: { was: '$state', state: 'deleting', deleting: { why: 'hand', at: new Date(), by: { $literal: who.username } } } }]);
      await ask('mover', 'marked', {}).catch(() => {});            // it finds them by itself, too
      return shown(r);
    }),
  ];
}
