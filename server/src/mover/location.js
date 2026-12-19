import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isDatabaseError, isDuplicate } from '../shared/database.js';
import { israelTime } from '../shared/israel-time.js';
import { pool } from '../shared/pool.js';
import { AskError } from '../shared/worker.js';
import { Place, PlaceError } from './place.js';
import { removeWorkCopy } from './remove-work-copy.js';

const DAY = 86_400_000;
const GB = 1e9;
export const LOCATION_TIMING = {
  idleMs: 5_000,
  verifyMs: 30_000,
  retryMs: [10_000, 20_000, 40_000, 80_000, 160_000, 300_000],   // for an unreachable folder, and for a file that can't be moved
  usageMs: 60_000,
  totalMs: 10 * 60_000,
  firstCheckMs: 60_000,
  finalMs: 8_000,                                               // to move the last files when the program stops
};
const COPIES = 3;
const MAX_MISSING = 0.2;                                          // more than this in one pass is probably not a cleanup

/** The proper name of a recording in a storage folder. `n` is above 1 when the name is taken. */
export function nameFor({ slug, startUtc }, n = 1) {
  const { date, stamp } = israelTime(startUtc.getTime());
  return { folder: `${slug}/${date}`, relPath: `${slug}/${date}/${slug}_${stamp}${n > 1 ? `-${n}` : ''}.ts` };
}

/**
 * One storage folder: moves files into it, measures its space, and finds files that disappeared.
 * Each folder works on its own, so one that can't be reached does not hold up another.
 */
export class Location extends EventEmitter {
  #l; #db; #log; #config; #timing; #place; #others;
  #state = 'unknown'; #tries = 0; #nextVerify = 0; #space = null; #usage = null; #total = null;
  #nextUsage = 0; #nextTotal = 0; #nextCheck; #tooMany = null; #unknown = 0; #last = null; #confirmed = null; #comparing = false;
  #later = new Map();           // entry -> {tries, at}, files that could not be moved
  #stopping = false; #deadline = Infinity; #wake = null; #kicked = false; #loop = null;
  /** When the current operation began. The program uses it to notice one that hangs. */
  busySince = null;

  constructor({ location, others, installation, db, log, config, timing = {} }) {
    super();
    this.#l = location; this.#others = others; this.#db = db; this.#log = log; this.#config = config;
    this.#timing = { ...LOCATION_TIMING, ...timing };
    this.#nextCheck = Date.now() + this.#timing.firstCheckMs;
    this.#place = new Place({ root: location.root, id: location.id, installation });
  }

  start() { this.#loop = this.#run(); }

  /** Ends the copies that were begun, and moves the last files if there is time. The rest moves at the next start. */
  async stop() {
    this.#stopping = true;
    this.#deadline = Date.now() + this.#timing.finalMs;
    this.kick();
    await this.#loop;
    try {
      while (this.#state === 'ok' && Date.now() < this.#deadline && await this.#moveSome());
    } catch { /* it was reported before, or the database is already closed */ }
  }

  /** Compares the folder with the database as soon as possible. */
  compare() { this.#comparing = true; this.#nextCheck = 0; this.kick(); }

  /** Somebody saw the numbers with this token and says that the files were removed on purpose. */
  confirmMissing(token) {
    if (!this.#tooMany || this.#tooMany.token !== token) throw new AskError('numbers-changed');
    this.#confirmed = this.#tooMany.ids;
    this.compare();
    return { missing: this.#tooMany.missing };
  }

  kick() { this.#kicked = true; this.#wake?.(); }

  status() {
    const { cleanupDays } = this.#l;
    const u = this.#usage;
    const s = this.#space;
    const daysLeft = u?.perDay > 0 && s ? s.free / u.perDay : null;
    const cleanup = cleanupDays && u?.perDay > 0 && s && this.#total !== null
      ? { days: cleanupDays, needed: cleanupDays * u.perDay, available: s.free + this.#total, fits: cleanupDays * u.perDay <= s.free + this.#total } : null;
    const warnings = [];
    if (this.#state === 'ok') {
      if (s && s.free < s.total / 10) warnings.push('low-space');
      if (cleanup) { if (!cleanup.fits) warnings.push('cleanup-too-late'); } else if (daysLeft !== null && daysLeft < 7) warnings.push('soon-full');
    }
    if (this.#tooMany) warnings.push('too-many-missing');
    return {
      id: this.#l.id, name: this.#l.name, default: this.#l.default, state: this.#state,
      total: s?.total ?? null, free: s?.free ?? null, perDay: u?.perDay ?? null, daysLeft, cleanup,
      missing: u?.missing ?? 0, unknown: this.#unknown, warnings,
      comparing: this.#comparing, lastCheck: this.#last,
      tooMany: this.#tooMany && { token: this.#tooMany.token, missing: this.#tooMany.missing, checked: this.#tooMany.checked },
    };
  }

  async #run() {
    while (!this.#stopping) {
      this.#kicked = false;
      let more = false;
      try {
        more = await this.#round();
        this.emit('database', true);
      } catch (e) {
        if (isDatabaseError(e)) this.emit('database', false, e);
        else this.#trouble(e);
      }
      this.busySince = null;
      this.emit('status');
      if (more || this.#stopping || this.#kicked) continue;
      const idle = this.#state === 'ok' ? this.#timing.idleMs : Math.min(this.#timing.idleMs, Math.max(50, this.#nextVerify - Date.now()));
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, idle);
        this.#wake = () => { clearTimeout(timer); resolve(); };
      });
      this.#wake = null;
    }
  }

  #trouble(e) {
    const state = e instanceof PlaceError ? e.state : 'unreachable';
    const { retryMs } = this.#timing;
    this.#nextVerify = Date.now() + retryMs[Math.min(this.#tries, retryMs.length - 1)];
    this.#tries += 1;
    if (state !== this.#state) this.#log.error(e, `storage folder "${this.#l.name}" can not be used, files wait`);
    this.#state = state;
    this.#space = null;
  }

  async #busy(promise) {
    this.busySince = Date.now();
    return promise;
  }

  /** Returns true when there is probably more to move. */
  async #round() {
    const now = Date.now();
    if (now < this.#nextVerify && this.#state !== 'ok') return false;
    if (now >= this.#nextVerify) await this.#verify();
    const moved = await this.#moveSome();
    if (now >= this.#nextUsage) await this.#measure(now);
    if (now >= this.#nextCheck) {
      this.#comparing = true;
      try { await this.#findMissing(); } finally { this.#comparing = false; }
      this.#nextCheck = Date.now() + this.#config.storage.checkHours * 3_600_000;
      this.#nextUsage = 0;
    }
    return moved > 0;
  }

  async #verify() {
    const known = await this.#db.locations.findOne({ _id: this.#l.id });
    await this.#busy(this.#place.verify(!known));
    if (!known || known.name !== this.#l.name) await this.#db.locations.updateOne({ _id: this.#l.id }, { $set: { name: this.#l.name }, $setOnInsert: { since: new Date() } }, { upsert: true });
    this.#space = await this.#busy(this.#place.space());
    if (this.#state !== 'ok') {
      this.#log.info(`storage folder "${this.#l.name}" can be used`);
      this.#later.clear();
    }
    this.#state = 'ok';
    this.#tries = 0;
    this.#nextVerify = Date.now() + this.#timing.verifyMs;
  }

  async #moveSome() {
    const mine = this.#l.default ? { wanted: { $nin: this.#others } } : { wanted: this.#l.id };
    const now = Date.now();
    const resting = [...this.#later.values()].filter((x) => x.at > now).map((x) => x.id);
    const list = await this.#db.recordings.find({
      work: true, _id: { $nin: resting },
      // A place that was reserved in a folder no longer in the list is given up.
      $or: [{ locationId: this.#l.id }, { state: 'indexed', ...mine, locationId: { $nin: this.#others } }],
    }).sort({ startUtc: 1 }).limit(60).toArray();
    let moved = 0;
    let broken = null;
    await pool(list, COPIES, async (r) => {
      if (broken || Date.now() > this.#deadline) return;
      try {
        await this.#move(r);
        this.#later.delete(r.origin);
        moved += 1;
      } catch (e) {
        if (isDatabaseError(e)) { broken = e; return; }
        const tries = (this.#later.get(r.origin)?.tries ?? 0) + 1;
        const { retryMs } = this.#timing;
        this.#later.set(r.origin, { id: r._id, tries, at: Date.now() + retryMs[Math.min(tries, retryMs.length) - 1] });
        if (tries === 1) this.#log.warn({ err: e, file: r.origin }, 'a file could not be moved, trying again later');
        this.#nextVerify = 0;                                    // is the folder still there?
      }
    });
    if (broken) throw broken;
    if (moved) this.emit('moved', moved);
    return moved;
  }

  async #move(r) {
    const { recordings } = this.#db;
    const work = path.join(this.#config.recorder.workDir, ...r.origin.split('/'));
    const reserved = r.locationId === this.#l.id;
    const { relPath } = reserved ? r : await this.#reserve(r);
    if (r.state === 'indexed') {
      // Only a file that was there before can be our own finished copy: the name was free when it was reserved.
      const there = reserved ? await this.#busy(this.#place.size(relPath)) : null;
      if (there !== null && there !== r.size) throw new Error('another file took the reserved name');
      if (there === null && !existsSync(work)) {
        // Somebody removed it from the working folder before it was moved.
        this.#log.error({ file: r.origin }, 'a file disappeared from the working folder');
        await recordings.updateOne({ _id: r._id }, { $set: { state: 'missing', missingSince: new Date() }, $unset: { work: '' } });
        return;
      }
      if (there === null && !await this.#busy(this.#place.take(work, relPath))) {
        const { free } = await this.#busy(this.#place.space());
        if (free < this.#config.recorder.minFreeGb * GB + r.size) throw new Error('the storage folder is nearly full');
        await this.#busy(this.#place.copy(work, relPath, r.size));
      }
      await recordings.updateOne({ _id: r._id }, { $set: { state: 'stored', storedAt: new Date() } });
    }
    await this.#busy(removeWorkCopy(work, this.#place.path(relPath), r.size));
    await recordings.updateOne({ _id: r._id }, { $unset: { work: '' } });
  }

  /** Writes the place into the entry before anything is moved, so that an interrupted move can be finished. */
  async #reserve(r) {
    for (let n = 1; n < 100; n += 1) {
      const name = nameFor(r, n);
      if (await this.#busy(this.#place.size(name.relPath)) !== null) continue;
      try {
        await this.#db.recordings.updateOne({ _id: r._id }, { $set: { locationId: this.#l.id, ...name } });
        return name;
      } catch (e) {
        if (!isDuplicate(e)) throw e;
      }
    }
    throw new Error('no free name was found');
  }

  async #measure(now) {
    const { recordings } = this.#db;
    const stored = { locationId: this.#l.id, state: 'stored' };
    const since = new Date(now - DAY);
    const [[day], older, missing] = await Promise.all([
      recordings.aggregate([{ $match: { ...stored, endUtc: { $gte: since } } }, { $group: { _id: null, bytes: { $sum: '$size' }, first: { $min: '$endUtc' } } }]).toArray(),
      recordings.findOne({ ...stored, endUtc: { $lt: since } }, { projection: { _id: 1 } }),
      recordings.countDocuments({ locationId: this.#l.id, state: 'missing' }),
    ]);
    // A figure from a few minutes would only be a guess.
    const hours = older ? 24 : day ? (now - day.first) / 3_600_000 : 0;
    this.#usage = { perDay: day && hours >= 1 ? (day.bytes / hours) * 24 : null, missing };
    this.#nextUsage = now + this.#timing.usageMs;
    if (now >= this.#nextTotal) {
      const [all] = await recordings.aggregate([{ $match: stored }, { $group: { _id: null, bytes: { $sum: '$size' } } }]).toArray();
      this.#total = all?.bytes ?? 0;
      this.#nextTotal = now + this.#timing.totalMs;
    }
  }

  /** Compares the folder with the database. Nothing is changed unless the whole pass looks like an ordinary cleanup. */
  async #findMissing() {
    const { recordings } = this.#db;
    const here = { locationId: this.#l.id };
    await this.#busy(this.#place.verify(false));
    let checked = 0;
    let unknown = 0;
    let unclear = 0;
    const gone = [];
    const back = [];
    for (const folder of await recordings.distinct('folder', { ...here, state: { $in: ['stored', 'missing'] } })) {
      if (this.#stopping) return;
      // First the database and then the folder: a file that arrives in between is then not taken for a missing one.
      const entries = await recordings.find({ ...here, folder, state: { $in: ['stored', 'missing'] } }, { projection: { relPath: 1, state: 1 } }).toArray();
      let names;
      try {
        names = new Set(await this.#busy(this.#place.names(folder)));
      } catch {
        unclear += 1;
        continue;
      }
      for (const e of entries) {
        const name = path.posix.basename(e.relPath);
        if (e.state === 'stored') checked += 1;
        if (names.delete(name)) { if (e.state === 'missing') back.push(e._id); continue; }
        if (e.state === 'stored') gone.push(e);
      }
      const extra = [...names].filter((n) => n.endsWith('.ts')).map((n) => `${folder}/${n}`);
      if (extra.length) unknown += extra.length - await recordings.countDocuments({ ...here, relPath: { $in: extra } });
    }
    // The disk may have been unplugged during the pass.
    await this.#busy(this.#place.verify(false));
    this.#unknown = unknown;
    if (back.length) await recordings.updateMany({ _id: { $in: back } }, { $set: { state: 'stored' }, $unset: { missingSince: '' } });
    const result = { checked, missing: gone.length, returned: back.length, unknown, unclear };
    const confirmed = this.#confirmed;
    this.#confirmed = null;
    this.#last = { at: Date.now(), ...result };
    // Only exactly what was shown counts as confirmed. If more is missing now, somebody must look again.
    if (gone.length > checked * MAX_MISSING && !(confirmed && gone.every((e) => confirmed.has(String(e._id))))) {
      if (!this.#tooMany) this.#log.error(result, `far too many files of "${this.#l.name}" are missing at once, nothing was marked`);
      this.#tooMany = { ...result, token: randomUUID(), ids: new Set(gone.map((e) => String(e._id))) };
      return;
    }
    this.#tooMany = null;
    let marked = 0;
    await pool(gone, COPIES, async (e) => {
      if (await this.#busy(this.#place.size(e.relPath)) !== null) return;
      marked += (await recordings.updateOne({ _id: e._id, state: 'stored' }, { $set: { state: 'missing', missingSince: new Date() } })).modifiedCount;
    });
    this.#log.info({ ...result, marked }, `"${this.#l.name}" was compared with the database`);
    const { missingEntryDays } = this.#config.storage;
    if (missingEntryDays) {
      const { deletedCount } = await recordings.deleteMany({ ...here, state: 'missing', missingSince: { $lt: new Date(Date.now() - missingEntryDays * DAY) } });
      if (deletedCount) this.#log.info({ entries: deletedCount }, 'old entries of missing files were removed from the database');
    }
    this.#nextTotal = 0;
  }
}
