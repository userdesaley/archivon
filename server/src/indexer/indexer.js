import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseSources } from '../recorder/sources.js';
import { Database, isDatabaseError, isDuplicate } from '../shared/database.js';
import { israelTime } from '../shared/israel-time.js';
import { pool } from '../shared/pool.js';
import { findProgram } from '../shared/programs.js';
import { BadFile, probe } from './probe.js';
import { WorkFolder } from './work-folder.js';

const TIMING = { passMs: 10_000, soonMs: 150, unreportedMs: 5_000, finalMs: 12_000 };
const PROBES = 4;                                                // a hundred cameras finish a file in the same second

/**
 * Checks every finished file and enters it in the database. Works only on this computer's disk.
 *
 * The folder is the truth: each pass looks at all files in it, so nothing is lost when a message of the recorder,
 * the database, or this program itself was missing for a while. A message only makes a pass start at once
 * and tells the exact time.
 *
 * Emits 'status', and 'entered' when there is something to move.
 */
export class Indexer extends EventEmitter {
  #config; #log; #timing; #db; #work;
  #told = new Map();            // origin -> what the recorder said
  #entered = new Map();         // origin -> {size, mtimeMs}, files that are in the database and still in the folder
  #failed = new Map();          // origin -> how often a check went wrong
  #cameras = { at: null, bySlug: new Map() };
  #problems = new Set(); #waiting = { files: 0, bytes: 0, oldestMs: null }; #quarantine = 0;
  #timer = null; #pass = null; #again = false; #stopping = false;

  constructor({ config, log, timing = {} }) {
    super();
    this.#config = config; this.#log = log; this.#timing = { ...TIMING, ...timing };
    this.#db = config.database.uri ? new Database(config.database.uri) : null;
    this.#work = new WorkFolder(config.recorder.workDir);
  }

  start() { this.#soon(0); }

  /** The recorder finished a file: {slug, file, startMs, endMs, cutOff}. */
  finished(told) {
    const origin = path.relative(this.#config.recorder.workDir, told.file).replaceAll('\\', '/');
    if (this.#told.size < 20_000) this.#told.set(origin, told);  // beyond that the time of the last write is used
    this.#soon(this.#timing.soonMs);
  }

  /** The mover took files away. */
  moved() { this.#soon(this.#timing.soonMs); }

  status() { return { problems: [...this.#problems], waiting: this.#waiting, quarantine: this.#quarantine }; }

  /** Enters the last files before the program ends. */
  async stop() {
    clearTimeout(this.#timer);
    this.#stopping = true;
    await this.#pass;
    if (this.#told.size && !this.#problems.has('database')) {
      let timer;
      await Promise.race([this.#run(), new Promise((resolve) => { timer = setTimeout(resolve, this.#timing.finalMs); })]);
      clearTimeout(timer);
    }
    await this.#db?.close();
  }

  #soon(ms) {
    if (this.#stopping) return;
    if (this.#pass) { this.#again = true; return; }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(async () => {
      this.#pass = this.#run();
      await this.#pass;
      this.#pass = null;
      const { soonMs, passMs } = this.#timing;
      this.#soon(this.#again ? soonMs : passMs);
      this.#again = false;
    }, ms);
  }

  #problem(name, on) { if (on) this.#problems.add(name); else this.#problems.delete(name); }

  async #run() {
    try {
      await this.#enterNewFiles();
    } catch (e) {
      if (isDatabaseError(e)) {
        if (!this.#problems.has('database')) this.#log.error(e, 'the database can not be used, files wait in the working folder');
        this.#problem('database', true);
      } else this.#log.error(e, 'looking through the working folder failed');
    }
    this.emit('status', this.status());
  }

  async #enterNewFiles() {
    const now = Date.now();
    const origins = await this.#work.files();
    const here = new Set(origins);
    for (const map of [this.#entered, this.#failed]) for (const o of map.keys()) if (!here.has(o)) map.delete(o);

    const fresh = [];
    for (const origin of origins) {
      if (this.#entered.has(origin)) continue;
      const s = await this.#work.stat(origin);
      if (!s) continue;
      // A file without a message: its message was lost, or it is being written, or the message is on its way.
      if (!this.#told.has(origin) && (now - s.mtimeMs < this.#timing.unreportedMs || await this.#work.isOpen(origin))) continue;
      fresh.push({ origin, ...s });
    }
    const all = [...fresh, ...this.#entered.values()];
    this.#waiting = { files: all.length, bytes: all.reduce((a, f) => a + f.size, 0), oldestMs: all.length ? now - Math.min(...all.map((f) => f.mtimeMs)) : null };
    this.#quarantine = await this.#work.quarantined();

    this.#problem('database-not-set', !this.#db);
    if (!this.#db) return;
    await this.#db.ready();
    if (this.#problems.has('database')) this.#log.info('the database can be used again');
    this.#problem('database', false);
    await this.#readCameras();                                   // also without new files: a changed group is a changed permission
    if (!fresh.length) return;

    let ffprobe;
    try {
      ffprobe = findProgram(this.#config.recorder.ffmpegDir, 'ffprobe.exe');
      this.#problem('ffprobe-missing', false);
    } catch (e) {
      if (!this.#problems.has('ffprobe-missing')) this.#log.error(e, 'files can not be checked');
      this.#problem('ffprobe-missing', true);
      return;
    }
    const known = new Map();
    for (let i = 0; i < fresh.length; i += 1000) {
      const some = fresh.slice(i, i + 1000).map((f) => f.origin);
      for await (const r of this.#db.recordings.find({ origin: { $in: some } }, { projection: { origin: 1, state: 1 } })) known.set(r.origin, r.state);
    }
    let entered = 0;
    await pool(fresh, PROBES, async (f) => {
      // Entered as damaged, but the program ended before the file was put aside.
      if (known.get(f.origin) === 'quarantined') await this.#work.quarantine(f.origin);
      else if (known.has(f.origin)) this.#entered.set(f.origin, f);
      else if (!await this.#enter(ffprobe, f)) return;           // what the recorder said is needed for the next try
      else if (this.#entered.has(f.origin)) entered += 1;
      this.#told.delete(f.origin);
    });
    if (entered) {
      this.#log.info({ files: entered }, 'files entered');
      this.emit('entered');
    }
  }

  /** The list of the recorder. Cameras stay known in the database after they are removed from the list. */
  async #readCameras() {
    let text;
    try {
      text = await readFile(path.join(this.#config.dataDir, 'state', 'sources.last-good.json'), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    if (text === this.#cameras.text) return;
    const list = parseSources(text);
    if (list.length) {
      await this.#db.sources.bulkWrite(list.map((s) => ({ updateOne: { filter: { _id: s.id }, update: { $set: { slug: s.slug, name: s.name, groups: s.groups } }, upsert: true } })));
    }
    // Recordings were found for a camera folder that was in no list then. Now it is, so they belong to this camera.
    for (const found of await this.#db.sources.find({ found: true, slug: { $in: list.map((s) => s.slug) } }).toArray()) {
      const { id } = list.find((s) => s.slug === found.slug);
      if (id === found._id) continue;
      await this.#db.recordings.updateMany({ sourceId: found._id }, { $set: { sourceId: id } });
      await this.#db.sources.deleteOne({ _id: found._id });
    }
    this.#cameras = { text, bySlug: new Map(list.map((s) => [s.slug, s])) };
  }

  /** Returns false when the file must be tried again. */
  async #enter(ffprobe, f) {
    const slug = f.origin.slice(0, f.origin.indexOf('/'));
    const told = this.#told.get(f.origin);
    const camera = this.#cameras.bySlug.get(slug);
    const sourceId = camera?.id ?? told?.sourceId ?? (await this.#db.sources.findOne({ slug }))?._id ?? null;
    const endMs = told?.endMs ?? Math.round(f.mtimeMs);
    const base = { origin: f.origin, sourceId, slug, size: f.size, cutOff: told?.cutOff ?? null, enteredAt: new Date() };
    let measured;
    try {
      measured = await probe(ffprobe, this.#work.path(f.origin));
    } catch (e) {
      if (!await this.#work.stat(f.origin)) return true;         // somebody removed it
      const tries = (this.#failed.get(f.origin) ?? 0) + 1;
      this.#failed.set(f.origin, tries);
      // A busy computer can make a check fail, so a file is called damaged only after several tries.
      if (tries < (e instanceof BadFile ? 2 : 5)) return false;
      const startMs = Math.min(told?.startMs ?? endMs, endMs);
      await this.#insert({ ...base, state: 'quarantined', why: e.message.slice(0, 200), startUtc: new Date(startMs), endUtc: new Date(endMs), localDate: israelTime(startMs).date });
      await this.#work.quarantine(f.origin);
      this.#log.warn({ file: f.origin, why: e.message }, 'a damaged file was put aside');
      return true;
    }
    // The right start is the moment the file was finished minus its measured length.
    const startMs = endMs - measured.durationMs;
    await this.#insert({
      ...base, state: 'indexed', work: true, wanted: camera?.location ?? null, container: 'mpegts',
      startUtc: new Date(startMs), endUtc: new Date(endMs), localDate: israelTime(startMs).date, ...measured,
    });
    this.#entered.set(f.origin, f);
    return true;
  }

  async #insert(entry) {
    try {
      await this.#db.recordings.insertOne(entry);
    } catch (e) {
      if (!isDuplicate(e)) throw e;                              // it was entered, only the answer was lost
    }
  }
}
