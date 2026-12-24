import { createHash } from 'node:crypto';
import { z } from 'zod';

// The rules for deleting recordings, and what they would delete. The preview on the screen and the mover use the same
// functions, so what is shown is what happens.

export const DAY = 86_400_000;
const GB = 1e9;
export const YOUNGEST = DAY;                                      // nothing younger is ever deleted automatically

const days = z.int().min(1).max(3650);
const schema = z.strictObject({
  on: z.boolean().default(false),
  days: days.default(30),
  freePercent: z.number().min(1).max(50).default(5),
  freeGb: z.number().min(1).max(100_000).default(20),
  // Other numbers of days: {camera folder: days}. The folder name never changes, also when a camera is removed and added again.
  cameras: z.record(z.string().regex(/^[a-z0-9-]{1,60}$/), days).default({}),
  // Set when somebody saw what will be deleted and agreed: when, for which folders, and a print of exactly these rules.
  approved: z.strictObject({ at: z.int(), locations: z.array(z.string()), print: z.string() }).optional(),
});

/** Returns {rules} or {issues: [{field, code}]}. An empty object is "off". */
export function parseDeletion(value) {
  const r = schema.safeParse(value);
  return r.success ? { rules: r.data } : { issues: r.error.issues.map((i) => ({ field: String(i.path[0] ?? i.keys?.[0] ?? ''), code: 'invalid' })) };
}

export const printOf = ({ on, days: d, freePercent, freeGb, cameras }) => createHash('sha256').update(JSON.stringify([on, d, freePercent, freeGb, Object.entries(cameras).sort(([a], [b]) => (a < b ? -1 : 1))])).digest('hex');
/** Rules that somebody wrote into the file by hand were seen by nobody together with what they delete. */
export const isApproved = (rules) => rules.approved?.print === printOf(rules);

/** Deleting begins when less than `from` is free, and ends when `to` is free. */
export function limitsOf({ freePercent, freeGb }, total, minFreeGb) {
  // Never below the space at which Archivon stops storing, and never more than half of a small disk.
  const from = Math.min(total / 2, Math.max((total * freePercent) / 100, freeGb * GB, minFreeGb * 1.5 * GB));
  return { from, to: from + Math.min(total / 100, 10 * GB) };
}

export const cutoffOf = (rules, camera, now) => now - Math.max(YOUNGEST, (Object.hasOwn(rules.cameras, camera) ? rules.cameras[camera] : rules.days) * DAY);

/** Entries whose file may be deleted: it is in the storage folder, nothing is happening with it, and it is still the same. */
export const DELETABLE = { state: { $in: ['stored', 'quarantined'] }, work: { $exists: false }, keep: { $exists: false }, relPath: { $exists: true } };

/** The folder names of all cameras that have recordings in this storage folder. */
export const camerasIn = (db, locationId) => db.recordings.distinct('slug', { locationId });

/**
 * What the rules delete now in one folder: {files, bytes, until}. `until` is the end of the newest one.
 * `space`: {total, free}, or null when only the age counts.
 */
export async function amountOf(db, locationId, rules, now, { space = null, minFreeGb = 0 } = {}) {
  const sum = { files: 0, bytes: 0, until: null };
  const add = (files, bytes, until) => { if (files) { sum.files += files; sum.bytes += bytes; sum.until = Math.max(sum.until ?? 0, until); } };
  for (const slug of await camerasIn(db, locationId)) {
    const [x] = await db.recordings.aggregate([
      { $match: { locationId, slug, state: { $in: ['stored', 'quarantined'] }, endUtc: { $lt: new Date(cutoffOf(rules, slug, now)) } } },
      { $group: { _id: null, files: { $sum: 1 }, bytes: { $sum: '$size' }, until: { $max: '$endUtc' } } },
    ]).toArray();
    if (x) add(x.files, x.bytes, x.until.getTime());
  }
  if (!space) return sum;
  const { from, to } = limitsOf(rules, space.total, minFreeGb);
  let need = space.free + sum.bytes < from ? to - space.free - sum.bytes : 0;
  if (need <= 0) return sum;
  const rest = db.recordings.find({ locationId, state: 'stored', endUtc: { $lt: new Date(now - YOUNGEST) } }, { projection: { slug: 1, size: 1, endUtc: 1 } }).sort({ endUtc: 1 });
  for await (const r of rest) {
    if (need <= 0) break;
    if (r.endUtc.getTime() < cutoffOf(rules, r.slug, now)) continue;   // counted by its age
    add(1, r.size, r.endUtc.getTime());
    need -= r.size;
  }
  return sum;
}
