import { camerasIn, cutoffOf, DAY, DELETABLE, isApproved, limitsOf, YOUNGEST } from '../shared/deletion.js';
import { israelTime } from '../shared/israel-time.js';
import { pool } from '../shared/pool.js';
import { deleteRecording, removeEmptyDay } from './delete-recording.js';

const GB = 1e9;
export const DELETION = {
  everyMs: 60_000,                                                // how often the rules are applied
  saveMs: 10 * 60_000,                                            // how often the time of the last look is kept
  jumpMs: 3 * DAY,                                                // a longer pause, or a clock that jumped, needs a person
  restMs: 5 * 60_000,                                             // for a file that can't be deleted now
  clock: () => Date.now(),
  leastBytes: 20 * GB,                                            // may always be deleted for space in a day
  stallBytes: 2 * GB,                                             // after this much, there must be more space than before
};
const BATCH = 100;
const AT_ONCE = 4;
/** Reasons after which only a person can say that it goes on. The others end by themselves. */
export const NEEDS_PERSON = ['clock', 'new-folder', 'found', 'too-much', 'not-freed'];

/**
 * Deletes recordings in one storage folder: what a person has marked, then what the rules say.
 *
 * Deleting has two steps. First the entry becomes 'deleting', which hides the recording. Then the file is deleted and
 * the entry becomes 'deleted'. After a stop in between, the next start finishes it.
 *
 * It stops and asks when something looks wrong, because nothing here can be taken back:
 *   changed     the rules were written into the file by hand
 *   clock       the clock jumped, or Archivon was off for days
 *   new-folder  this folder was not there when the rules were agreed to, and has recordings that are over the limit
 *   found       old recordings were found in the folder, and some are over the limit
 *   too-much    far more than a normal day was deleted for space
 *   not-freed   deleting doesn't make space, as with a network drive that has a recycle bin
 * And it says when it can't help: 'too-small' (everything left is younger than a day), 'no-rights'.
 */
export class Deletion {
  #id; #name; #db; #place; #log; #config; #rules; #busy; #space; #perDay; #timing;
  #state = null; #savedAt = 0; #next = 0; #why = null; #run = null; #refused = false; #agreed = false; #later = new Map(); #waiting = 0; #oldest = null;

  /** `rules()`, `perDay()`: what counts at the moment. `busy` watches an operation on the folder that may hang. */
  constructor({ location, db, place, log, config, rules, busy, space, perDay, timing = {} }) {
    this.#id = location.id; this.#name = location.name; this.#db = db; this.#place = place; this.#log = log; this.#config = config;
    this.#rules = rules; this.#busy = busy; this.#space = space; this.#perDay = perDay; this.#timing = { ...DELETION, ...timing };
  }

  status() {
    return { on: this.#rules()?.on === true, why: this.#why ?? (this.#refused ? 'no-rights' : null), waiting: this.#waiting, today: this.#state?.day ?? null, oldest: this.#oldest };
  }

  /** The rules have changed, or somebody has marked something. */
  look() { this.#next = 0; }

  /** Bytes that came into the folder. They take the space that deleting has freed. */
  added(bytes) { if (this.#run) this.#run.added += bytes; }

  /** Old recordings were entered. Somebody may have just brought them back, so they are not deleted without asking. */
  async found() {
    const rules = this.#rules();
    if (!rules?.on) return;
    await this.#load();
    if (await this.#anyDue(rules, this.#timing.clock())) await this.#stop('found');
  }

  /** Somebody saw the numbers and says that it goes on. It counts from the next step, so nothing happens beside it. */
  confirm() { this.#agreed = true; this.look(); }

  async #goOn(now) {
    this.#agreed = false;
    this.#state.stopped = null; this.#state.asOf = now;
    await this.#allow(this.#rules(), now);
    await this.#save(now);
    this.#why = null; this.#run = null; this.#next = 0;
    this.#log.info(`deleting in "${this.#name}" was allowed to go on`);
  }

  /** Deletes a few. Returns true when there is probably more to do. `pause`: the folder is being searched. */
  async some({ pause = false } = {}) {
    const now = this.#timing.clock();
    await this.#load();
    if (this.#agreed) await this.#goOn(now);
    if (await this.#finishMarked(now)) return true;
    const rules = this.#rules();
    if (!rules?.on) { this.#why = null; this.#run = null; return false; }
    // When the clock went back, the next look would be years away. It must see that, see `asOf` below.
    if (pause || (now < this.#next && this.#next - now <= this.#timing.everyMs)) return false;
    this.#next = now + this.#timing.everyMs;
    const why = await this.#reasonToStop(rules, now);
    if (why) { this.#say(why); return false; }
    const due = await this.#due(rules, now);
    const more = due.length ? await this.#mark(due, 'age', now) : await this.#forSpace(rules, now);
    if (more) this.#next = 0;
    else {
      this.#oldest = (await this.#db.recordings.findOne({ locationId: this.#id, state: 'stored' }, { sort: { endUtc: 1 }, projection: { endUtc: 1 } }))?.endUtc.getTime() ?? null;
      // Also when the clock went back. Going forward again is then noticed as a jump, or everything that was recorded
      // with the wrong date would be taken for old and deleted.
      this.#state.asOf = now;
      if (Math.abs(now - this.#savedAt) >= this.#timing.saveMs) await this.#save(now);
    }
    return more;
  }

  // --- may it?

  async #reasonToStop(rules, now) {
    const s = this.#state;
    if (!isApproved(rules)) return 'changed';
    const { at, locations } = rules.approved;
    if (locations.includes(this.#id) && at !== s.approvedAt) {
      Object.assign(s, { approvedAt: at, asOf: at, stopped: null });
      await this.#allow(rules, now);
      await this.#save(now);
    }
    if (s.asOf === undefined) {
      if (await this.#anyDue(rules, now)) return 'new-folder';
      s.asOf = now;
      await this.#save(now);
    }
    if (s.stopped) return s.stopped;
    if (now - s.asOf > this.#timing.jumpMs && await this.#anyDue(rules, now)) return 'clock';
    return null;
  }

  async #anyDue(rules, now) { return (await this.#due(rules, now, 1)).length > 0; }

  #say(why) {
    if (why !== null && why !== this.#why) this.#log.error({ why }, `deleting in "${this.#name}" has stopped`);
    this.#why = why;
  }

  async #stop(why) {
    this.#state.stopped = why;
    this.#run = null;
    this.#say(why);
    await this.#save(this.#timing.clock());
    return false;
  }

  // --- what?

  /** Recordings that are older than their camera's number of days, some of them. */
  async #due(rules, now, limit = BATCH) {
    const list = [];
    for (const slug of await camerasIn(this.#db, this.#id)) {
      if (list.length >= limit) break;
      list.push(...await this.#db.recordings.find({ locationId: this.#id, slug, ...DELETABLE, endUtc: { $lt: new Date(cutoffOf(rules, slug, now)) } }, { projection: { size: 1, endUtc: 1 } })
        .sort({ endUtc: 1 }).limit(limit - list.length).toArray());
    }
    return list;
  }

  #cap() { return Math.max(3 * (this.#perDay() ?? 0), this.#timing.leastBytes); }

  /** A new day for deleting for space. What somebody agreed to comes on top of the normal amount. */
  async #allow(rules, now) {
    let extra = 0;
    if (rules) { const { total, free } = await this.#busy(this.#space()); const { from, to } = limitsOf(rules, total, this.#config.recorder.minFreeGb); if (free < from) extra = to - free; }
    this.#state.window = { since: now, bytes: 0, allowed: extra + this.#cap() };
  }

  async #forSpace(rules, now) {
    const { total, free } = await this.#busy(this.#space());
    const { from, to } = limitsOf(rules, total, this.#config.recorder.minFreeGb);
    if (free >= (this.#run ? to : from)) { this.#run = null; this.#say(null); return false; }
    this.#run ??= { free, deleted: 0, added: 0 };
    const run = this.#run;
    if (run.deleted > this.#timing.stallBytes && free - run.free < run.deleted / 4 - run.added) return this.#stop('not-freed');
    const s = this.#state;
    if (!s.window || now - s.window.since > DAY || now < s.window.since) s.window = { since: now, bytes: 0, allowed: this.#cap() };
    if (s.window.bytes >= s.window.allowed) return this.#stop('too-much');
    const oldest = await this.#db.recordings.find({ locationId: this.#id, ...DELETABLE, state: 'stored', endUtc: { $lt: new Date(now - YOUNGEST) } }, { projection: { size: 1, endUtc: 1 } }).sort({ endUtc: 1 }).limit(BATCH).toArray();
    if (!oldest.length) { this.#run = null; this.#say('too-small'); return false; }
    const list = [];
    let bytes = 0;
    // Never past the normal amount either, not even within one step.
    const most = Math.min(to - free, s.window.allowed - s.window.bytes);
    for (const r of oldest) { if (bytes >= most) break; list.push(r); bytes += r.size; }
    s.window.bytes += bytes; run.deleted += bytes;
    this.#say(null);
    return this.#mark(list, 'space', now);
  }

  // --- doing it

  async #mark(list, why, now) {
    const { modifiedCount } = await this.#db.recordings.updateMany({ _id: { $in: list.map((r) => r._id) }, ...DELETABLE }, [{ $set: { was: '$state', state: 'deleting', deleting: { why, at: new Date(now) } } }]);
    if (why === 'age') this.#say(null);
    return modifiedCount > 0;
  }

  async #finishMarked(now) {
    const { recordings } = this.#db;
    for (const [id, x] of this.#later) if (x.at <= now) this.#later.delete(id);
    const marked = { locationId: this.#id, state: 'deleting' };
    const list = await recordings.find({ ...marked, _id: { $nin: [...this.#later.values()].map((x) => x.id) } }).sort({ endUtc: 1 }).limit(BATCH).toArray();
    this.#waiting = list.length < BATCH ? list.length + this.#later.size : await recordings.countDocuments(marked);
    if (!list.length) { if (!this.#later.size) this.#refused = false; return false; }
    await this.#busy(this.#place.verify(false));                 // in this moment it must be the right folder
    const [done, changed] = [[], []];
    let broken = null;
    await pool(list, AT_ONCE, async (r) => {
      if (broken) return;
      try {
        const result = await this.#busy(deleteRecording(this.#place, r));
        (result === 'changed' ? changed : done).push(r);
      } catch (e) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) { broken = e; return; }
        this.#later.set(String(r._id), { id: r._id, at: now + this.#timing.restMs });
      }
    });
    const ids = (some) => ({ _id: { $in: some.map((r) => r._id) }, state: 'deleting' });
    if (done.length) await recordings.updateMany(ids(done), { $set: { state: 'deleted', deletedAt: new Date() }, $unset: { unchecked: '', was: '' } });
    if (changed.length) {
      this.#log.warn({ files: changed.map((r) => r.relPath).slice(0, 5), count: changed.length }, 'these files are not the ones that were recorded, so they stay');
      await recordings.updateMany(ids(changed), [{ $set: { state: { $ifNull: ['$was', 'stored'] }, keep: true } }, { $unset: ['was', 'deleting'] }]);
    }
    await this.#note(done.filter((r) => r.deleting?.why !== 'hand'), now);
    if (broken) throw broken;
    const before = israelTime(now - 2 * DAY).date;
    for (const folder of new Set(done.map((r) => r.folder))) if (folder && folder.split('/')[1] < before) await this.#busy(removeEmptyDay(this.#place, folder));
    if (this.#later.size && !done.length && !changed.length && !this.#refused) this.#log.error(`recordings in "${this.#name}" can not be deleted: no right to do so, or another program holds them`);
    this.#refused = this.#later.size > 0 && !done.length && !changed.length;
    return done.length + changed.length > 0;
  }

  /** Adds up a day, and writes it into the audit log when the next one begins. */
  async #note(done, now) {
    const s = this.#state;
    const { date } = israelTime(now);
    if (s.day && s.day.date !== date) {
      const { date: day, files, bytes, until } = s.day;
      s.day = null;
      const keepMs = (this.#config.access?.auditDays ?? 365) * DAY;
      if (files) await this.#db.audit.insertOne({ at: new Date(now), action: 'recordings-cleaned', username: null, ip: null, detail: { folder: this.#name, day, files, gigabytes: Math.round(bytes / 1e7) / 100, until: new Date(until) }, expiresAt: new Date(now + keepMs) });
    }
    if (!done.length) return;
    s.day ??= { date, files: 0, bytes: 0, until: 0 };
    for (const r of done) { s.day.files += 1; s.day.bytes += r.size; s.day.until = Math.max(s.day.until, r.endUtc.getTime()); }
    await this.#save(now);
  }

  // --- what is remembered: {asOf, approvedAt, stopped, window, day}

  async #load() { this.#state ??= (await this.#db.locations.findOne({ _id: this.#id }, { projection: { deletion: 1 } }))?.deletion ?? {}; }

  async #save(now) { this.#savedAt = now; await this.#db.locations.updateOne({ _id: this.#id }, { $set: { deletion: this.#state } }, { upsert: true }); }
}
