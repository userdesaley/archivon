import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BadFile, probe } from '../indexer/probe.js';
import { isDatabaseError, isDuplicate } from '../shared/database.js';
import { israelTime } from '../shared/israel-time.js';
import { readName, timesOf } from '../shared/old-recording.js';
import { CAMERA_FOLDER, DAY_FOLDER, readOwnName } from '../shared/own-recording.js';
import { pool } from '../shared/pool.js';
import { findProgram } from '../shared/programs.js';
import { AskError } from '../shared/worker.js';
import { Connection } from './connect.js';
import { Deletion } from './deletion.js';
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
const OLD_AT_ONCE = 20;
const STATS_AT_ONCE = 8;
const SURELY_BAD = /moov atom not found|the file is empty|no video in the file|length can not be measured/;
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
  #spaceOf; #finding = null; #found = null; #nextCount = 0;
  #toCheck = null; #badTries = new Map();
  #later = new Map();           // entry -> {tries, at}, files that could not be moved
  #connection; #deletion = null;
  #stopping = false; #deadline = Infinity; #wake = null; #kicked = false; #loop = null;
  /** When the current operation began. The program uses it to notice one that hangs. */
  busySince = null;

  constructor({ location, others, installation, db, log, config, timing = {}, secret = null, attempt, rules = () => null, space = (place) => place.space() }) {
    super();
    this.#connection = new Connection({ root: location.root, login: location.login, secret, attempt });
    this.#l = location; this.#others = others; this.#db = db; this.#log = log; this.#config = config;
    this.#timing = { ...LOCATION_TIMING, ...timing };
    this.#nextCheck = Date.now() + this.#timing.firstCheckMs;
    this.#place = new Place({ root: location.root, id: location.id, installation, readOnly: location.readOnly === true });
    this.#spaceOf = space;
    // Recordings of the old system are never deleted: there is nothing here that could.
    if (!location.readOnly) {
      this.#deletion = new Deletion({
        location, db, place: this.#place, log, config, rules, timing: this.#timing.deletion,
        busy: (job) => this.#busy(job), space: () => space(this.#place), perDay: () => this.#usage?.perDay,
      });
    }
  }

  start() { this.#loop = this.#run(); }

  /** Ends the copies that were begun, and moves the last files if there is time. The rest moves at the next start. */
  async stop() {
    this.#stopping = true;
    this.#deadline = Date.now() + this.#timing.finalMs;
    this.kick();
    await this.#loop;
    try {
      while (!this.#l.readOnly && this.#state === 'ok' && Date.now() < this.#deadline && await this.#moveSome());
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

  /** Somebody says that no other Archivon uses this folder. Nothing in it is changed but the marker. */
  async adopt() {
    if (!['marker-wrong', 'marker-missing'].includes(this.#state)) throw new AskError('folder-not-ready');
    await this.#connection.open();
    await this.#place.mark();
    this.#log.info(`storage folder "${this.#l.name}" was taken over`);
    this.#tries = 0; this.#nextVerify = 0;
    this.find();
  }

  /** Looks for recordings that are in the folder but in no list, as after a new installation, and enters them. */
  find() {
    if (this.#l.readOnly) throw new AskError('folder-not-ready');
    this.#finding ??= { todo: null, added: 0, cameras: new Map() };
    this.#finding.asked = true;
    this.kick();
  }

  /** The rules for deleting have changed, or recordings were marked. */
  deletionChanged() { this.#deletion?.look(); this.kick(); }

  confirmDeletion() {
    if (!this.#deletion) throw new AskError('folder-not-ready');
    this.#deletion.confirm();
    this.kick();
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
    const deletion = this.#deletion?.status() ?? null;
    // With deleting at work, a full disk is what is wanted. Its own reasons are shown instead.
    if (this.#state === 'ok' && !this.#l.readOnly && !(deletion.on && !deletion.why)) {
      if (s && s.free < s.total / 10) warnings.push('low-space');
      if (cleanup) { if (!cleanup.fits) warnings.push('cleanup-too-late'); } else if (daysLeft !== null && daysLeft < 7) warnings.push('soon-full');
    }
    if (this.#tooMany) warnings.push('too-many-missing');
    return {
      id: this.#l.id, name: this.#l.name, default: this.#l.default, state: this.#state,
      total: s?.total ?? null, free: s?.free ?? null, perDay: u?.perDay ?? null, daysLeft, cleanup,
      missing: u?.missing ?? 0, unknown: this.#unknown, warnings,
      deletion,
      finding: this.#finding && { added: this.#finding.added }, found: this.#found,
      readOnly: this.#l.readOnly === true, toCheck: this.#toCheck,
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
    let moved = this.#l.readOnly ? await this.#checkOld() : await this.#moveSome();
    // What is being recorded now goes first. Finding and measuring old files uses the time in between.
    if (!this.#l.readOnly) {
      const deleted = await this.#deletion.some({ pause: this.#finding !== null });
      if (!moved) moved = await this.#findSome() || await this.#checkOld();
      moved ||= deleted;
    }
    if (now >= this.#nextUsage) await this.#measure(now);
    if (now >= this.#nextCheck) {
      this.#comparing = true;
      // Set before, so that a wish for another comparison during this one is not lost.
      this.#nextCheck = Date.now() + this.#config.storage.checkHours * 3_600_000;
      try { await this.#findMissing(); } catch (e) { this.#nextCheck = 0; throw e; } finally { this.#comparing = this.#nextCheck === 0; }
      this.#nextUsage = 0;
    }
    return moved > 0;
  }

  async #verify() {
    const known = await this.#db.locations.findOne({ _id: this.#l.id });
    if (this.#state !== 'ok') await this.#busy(this.#connection.open());
    await this.#busy(this.#place.verify(!known));
    if (!known || known.name !== this.#l.name) await this.#db.locations.updateOne({ _id: this.#l.id }, { $set: { name: this.#l.name }, $setOnInsert: { since: new Date() } }, { upsert: true });
    // The first time in this folder: perhaps an earlier installation has left recordings here.
    if (!known && !this.#l.readOnly) this.#finding ??= { todo: null, added: 0, cameras: new Map() };
    this.#space = await this.#busy(this.#spaceOf(this.#place));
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
        const { free } = await this.#busy(this.#spaceOf(this.#place));
        if (free < this.#config.recorder.minFreeGb * GB + r.size) throw new Error('the storage folder is nearly full');
        await this.#busy(this.#place.copy(work, relPath, r.size));
      }
      await recordings.updateOne({ _id: r._id }, { $set: { state: 'stored', storedAt: new Date() } });
      this.#deletion?.added(r.size);
    }
    await this.#busy(removeWorkCopy(work, this.#place.path(relPath), r.size));
    await recordings.updateOne({ _id: r._id }, { $unset: { work: '' } });
  }

  /**
   * Measures some files of the old system that were only entered by their name so far: length, picture, true time.
   * Slowly and behind everything else, because recording goes first. Returns how many were done.
   */
  async #checkOld() {
    const { recordings } = this.#db;
    const open = { locationId: this.#l.id, unchecked: true };
    const list = await recordings.find(open).sort({ _id: 1 }).limit(OLD_AT_ONCE).toArray();
    // Counting a million entries takes a while, so it is not done for every twenty files.
    if (list.length < OLD_AT_ONCE) this.#toCheck = list.length;
    else if (Date.now() >= this.#nextCount) { this.#toCheck = await recordings.countDocuments(open); this.#nextCount = Date.now() + 15_000; }
    if (!list.length) return 0;
    let ffprobe;
    try { ffprobe = findProgram(this.#config.recorder.ffmpegDir, 'ffprobe.exe'); } catch { return 0; }   // the indexer reports it
    let done = 0;
    let broken = null;
    await pool(list, 2, async (r) => {
      if (broken || this.#stopping) return;
      const finish = async (set) => { await recordings.updateOne({ _id: r._id, unchecked: true }, { $set: set, $unset: { unchecked: '' } }); this.#badTries.delete(r.relPath); done += 1; };
      try {
        let size;
        try { size = await this.#busy(this.#place.size(r.relPath)); } catch (e) { broken = e; return; } finally { this.busySince = null; }
        // Whether it is really gone is decided by the comparison, which knows an unplugged disk from a cleanup.
        if (size === null) { await finish({ 'legacy.timeBy': null }); return; }
        if (size === 0) throw new BadFile('the file is empty');
        const measured = await probe(ffprobe, this.#place.path(r.relPath), { behind: true });
        const { startMs, endMs, by } = timesOf((readName(path.posix.basename(r.relPath)) ?? readOwnName(path.posix.basename(r.relPath))).starts, r.legacy.writtenMs, measured.durationMs);
        await finish({ ...measured, size, startUtc: new Date(startMs), endUtc: new Date(endMs), localDate: israelTime(startMs).date, 'legacy.timeBy': by });
      } catch (e) {
        if (isDatabaseError(e)) { broken = e; return; }
        // A server that goes away in this moment looks like a bad file, too.
        const tries = (this.#badTries.get(r.relPath) ?? 0) + 1;
        this.#badTries.set(r.relPath, tries);
        if (tries < (!(e instanceof BadFile) ? 5 : SURELY_BAD.test(e.message) ? 1 : 3)) { this.#nextVerify = 0; return; }
        try { await finish({ state: 'quarantined', why: e.message.slice(0, 200) }); } catch (x) { broken = x; }
      }
    });
    if (broken) throw broken;
    return done;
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
  /**
   * One day of one camera at a time, the newest first. The files are entered with the time in their names, so they can be
   * watched at once, and are measured later. Nothing in the folder is changed. Returns false when there is nothing to do.
   */
  async #findSome() {
    const f = this.#finding;
    if (!f) return false;
    const names = (rel) => this.#busy(this.#place.names(rel));
    if (!f.todo) {
      const todo = [];
      for (const camera of (await names('')).filter((n) => CAMERA_FOLDER.test(n))) {
        let days = [];
        try { days = await names(camera); } catch (e) { if (e.code !== 'ENOTDIR') throw e; }
        todo.push(...days.filter((d) => DAY_FOLDER.test(d)).map((day) => ({ camera, day })));
      }
      f.todo = todo.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
      return true;
    }
    if (!f.todo.length) {
      this.#finding = null;
      this.#found = f.asked || f.added ? { at: Date.now(), added: f.added } : null;
      this.#nextUsage = 0; this.#nextTotal = 0;
      if (f.added) await this.#deletion.found();
      this.#log.info({ added: f.added }, `"${this.#l.name}" was searched for recordings`);
      return false;
    }
    const { camera, day } = f.todo[0];
    const folder = `${camera}/${day}`;
    const { recordings } = this.#db;
    const known = new Set(await recordings.distinct('relPath', { locationId: this.#l.id, folder, state: { $ne: 'deleted' } }));
    const fresh = (await names(folder)).map((n) => ({ relPath: `${folder}/${n}`, name: readOwnName(n) })).filter((x) => x.name?.camera === camera && !known.has(x.relPath));
    if (fresh.length) {
      if (!f.cameras.has(camera)) f.cameras.set(camera, await this.#cameraOf(camera));
      const sourceId = f.cameras.get(camera);
      const list = [];
      await pool(fresh, STATS_AT_ONCE, async ({ relPath, name }) => {
        const facts = await this.#place.facts(relPath);
        if (!facts) return;                                      // the cleanup tool may work at the same time
        const { startMs, endMs, by } = timesOf(name.starts, facts.writtenMs);
        list.push({
          origin: `found/${this.#l.id}/${relPath}`, sourceId, slug: camera, state: 'stored', container: 'mpegts', unchecked: true,
          locationId: this.#l.id, folder, relPath, size: facts.size, startUtc: new Date(startMs), endUtc: new Date(endMs), durationMs: endMs - startMs,
          localDate: israelTime(startMs).date, hasAudio: false, enteredAt: new Date(), legacy: { writtenMs: facts.writtenMs, timeBy: by },
        });
      });
      this.busySince = null;
      if (list.length) {
        // Somebody brought a deleted file back, for example out of the recycle bin of a network drive.
        await recordings.deleteMany({ locationId: this.#l.id, folder, state: 'deleted', relPath: { $in: list.map((x) => x.relPath) } });
        try { f.added += (await recordings.insertMany(list, { ordered: false })).insertedCount; } catch (e) {
          if (!isDuplicate(e) || [e.writeErrors].flat().some((w) => w && w.code !== 11000)) throw e;
          f.added += e.insertedCount ?? 0;
        }
      }
    }
    f.todo.shift();                                              // only now, so that a failure repeats this day
    return true;
  }

  /** The camera whose folder this is. One that is in no list gets a name in the database only, for playing. */
  async #cameraOf(slug) {
    const { sources } = this.#db;
    try {
      const now = JSON.parse(await readFile(path.join(this.#config.dataDir, 'state', 'sources.last-good.json'), 'utf8')).find((s) => s.slug === slug);
      if (now) return now.id;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const known = await sources.find({ slug }).toArray();
    if (known.length) return (known.find((s) => !s.found) ?? known[0])._id;
    const id = randomUUID();
    await sources.insertOne({ _id: id, slug, name: slug, groups: [], found: true });
    return id;
  }

  async #findMissing() {
    const { recordings } = this.#db;
    const here = { locationId: this.#l.id };
    await this.#busy(this.#place.verify(false));
    let checked = 0;
    let unknown = 0;
    let unclear = 0;
    let oldestLeft = Infinity;
    const leftIn = new Map();                                    // folder -> the oldest file that is still there
    const known = { $in: this.#l.readOnly ? ['stored', 'missing', 'quarantined'] : ['stored', 'missing'] };
    const gone = [];
    const back = [];
    for (const folder of await recordings.distinct('folder', { ...here, state: known })) {
      if (this.#stopping) return;
      // First the database and then the folder: a file that arrives in between is then not taken for a missing one.
      const entries = await recordings.find({ ...here, folder, state: known }, { projection: { relPath: 1, state: 1, startUtc: 1 } }).toArray();
      let names;
      try {
        names = new Set(await this.#busy(this.#place.names(folder)));
      } catch {
        unclear += 1;
        continue;
      }
      for (const e of entries) {
        const name = path.posix.basename(e.relPath);
        if (e.state !== 'missing') checked += 1;
        if (names.delete(name)) { oldestLeft = Math.min(oldestLeft, e.startUtc.getTime()); leftIn.set(folder, Math.min(leftIn.get(folder) ?? Infinity, e.startUtc.getTime())); if (e.state === 'missing') back.push(e._id); continue; }
        if (e.state !== 'missing') gone.push({ ...e, folder });
      }
      const extra = [...names].filter((n) => (this.#l.readOnly ? readName(n) !== null : n.endsWith('.ts'))).map((n) => `${folder}/${n}`);
      if (extra.length) unknown += extra.length - await recordings.countDocuments({ ...here, relPath: { $in: extra } });
    }
    // The disk may have been unplugged during the pass.
    await this.#busy(this.#place.verify(false));
    this.#unknown = unknown;
    if (back.length) await recordings.updateMany({ _id: { $in: back } }, { $set: { state: 'stored', ...(this.#l.readOnly ? { unchecked: true } : {}) }, $unset: { missingSince: '' } });
    const result = { checked, missing: gone.length, returned: back.length, unknown, unclear };
    const confirmed = this.#confirmed;
    this.#confirmed = null;
    this.#last = { at: Date.now(), ...result };
    // Only exactly what was shown counts as confirmed. If more is missing now, somebody must look again.
    // No new files come into a folder of the old system, so a cleanup tool empties it. It begins with the oldest ones.
    // Each camera is judged alone, because the tool may be at work in this moment and have done only some of them.
    const emptied = this.#l.readOnly && oldestLeft < Infinity && gone.every((e) => e.startUtc.getTime() < (leftIn.get(e.folder) ?? oldestLeft) + DAY);
    if (gone.length > checked * MAX_MISSING && !emptied && !(confirmed && gone.every((e) => confirmed.has(String(e._id))))) {
      if (!this.#tooMany) this.#log.error(result, `far too many files of "${this.#l.name}" are missing at once, nothing was marked`);
      this.#tooMany = { ...result, token: randomUUID(), ids: new Set(gone.map((e) => String(e._id))) };
      return;
    }
    this.#tooMany = null;
    let marked = 0;
    await pool(gone, COPIES, async (e) => {
      if (await this.#busy(this.#place.size(e.relPath)) !== null) return;
      marked += (await recordings.updateOne({ _id: e._id, state: e.state }, { $set: { state: 'missing', missingSince: new Date() } })).modifiedCount;
    });
    this.#log.info({ ...result, marked }, `"${this.#l.name}" was compared with the database`);
    const { missingEntryDays } = this.#config.storage;
    if (missingEntryDays) {
      const old = { $lt: new Date(Date.now() - missingEntryDays * DAY) };
      const deletedCount = (await recordings.deleteMany({ ...here, state: 'missing', missingSince: old })).deletedCount + (await recordings.deleteMany({ ...here, state: 'deleted', deletedAt: old })).deletedCount;
      if (deletedCount) this.#log.info({ entries: deletedCount }, 'old entries of missing files were removed from the database');
    }
    this.#nextTotal = 0;
  }
}
