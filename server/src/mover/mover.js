import { EventEmitter } from 'node:events';
import { Database } from '../shared/database.js';
import { ListFile } from '../shared/list-file.js';
import { Location } from './location.js';
import { parseLocations } from './locations.js';
import { installationId } from './place.js';

const TIMING = { listMs: 2_000, statusMs: 2_000, hangMs: 10 * 60_000 };

/**
 * Moves entered files to the storage folders. All network file work of Archivon is in this program,
 * because a dead server can hold up every file operation of a program for a long time.
 */
export class Mover extends EventEmitter {
  #config; #log; #timing; #locationTiming; #db; #list; #installation;
  #locations = new Map(); #problems = new Set(); #timers = new Set(); #stopping = false;
  #work = Promise.resolve();

  constructor({ config, log, timing = {}, locationTiming = {} }) {
    super();
    this.#config = config; this.#log = log;
    this.#timing = { ...TIMING, ...timing }; this.#locationTiming = locationTiming;
    this.#db = config.database.uri ? new Database(config.database.uri) : null;
    this.#list = new ListFile({
      dataDir: config.dataDir, name: 'locations', parse: (text) => parseLocations(text, config.recorder.workDir), log,
      onChange: () => this.#reconcile(), onProblem: (name, on) => this.#problem(name, on),
    });
  }

  async start() {
    this.#installation = await installationId(this.#config.dataDir);
    await this.#list.load();
    this.#reconcile();
    this.#every(this.#timing.listMs, async () => {
      try { await this.#list.check(); } catch (e) { this.#log.error(e, 'the list of storage folders could not be read'); }
      this.#problem('no-location', !this.#list.items.length);
    });
    this.#every(this.#timing.statusMs, () => {
      for (const { location } of this.#locations.values()) {
        // Windows gives up by itself after a while. If it does not, only a new start of this program helps.
        if (location.busySince !== null && Date.now() - location.busySince > this.#timing.hangMs) throw new Error('a storage folder does not answer at all');
      }
      this.emit('status', this.status());
    });
  }

  entered() { for (const { location } of this.#locations.values()) location.kick(); }

  async stop() {
    this.#stopping = true;
    for (const t of this.#timers) clearTimeout(t);
    await this.#reconcile();
    await this.#db?.close();
  }

  status() { return { problems: [...this.#problems], locations: [...this.#locations.values()].map(({ location }) => location.status()) }; }

  /** An error in `job` ends the program, and the supervisor starts it again. */
  #every(ms, job) {
    const run = async () => {
      if (this.#stopping) return;
      await job();
      if (this.#stopping) return;
      const timer = setTimeout(() => { this.#timers.delete(timer); run(); }, ms);
      this.#timers.add(timer);
    };
    run();
  }

  #problem(name, on) { if (on) this.#problems.add(name); else this.#problems.delete(name); }

  #database(ok, e) {
    if (!ok && !this.#problems.has('database')) this.#log.error(e, 'the database can not be used, nothing is moved');
    if (ok && this.#problems.has('database')) this.#log.info('the database can be used again');
    this.#problem('database', !ok);
  }

  #reconcile() {
    this.#work = this.#work.then(() => this.#match());
    return this.#work;
  }

  async #match() {
    const items = this.#db && !this.#stopping ? this.#list.items : [];
    const ids = items.map((l) => l.id);
    const key = (l) => JSON.stringify([l, ids]);
    const wanted = new Map(items.map((l) => [l.id, key(l)]));
    const gone = [...this.#locations].filter(([id, x]) => x.key !== wanted.get(id));
    await Promise.all(gone.map(([, x]) => x.location.stop()));
    for (const [id] of gone) this.#locations.delete(id);
    if (this.#stopping) return;
    for (const l of items) {
      if (this.#locations.has(l.id)) continue;
      const location = new Location({ location: l, others: ids.filter((id) => id !== l.id), installation: this.#installation, db: this.#db, log: this.#log, config: this.#config, timing: this.#locationTiming });
      location.on('moved', () => this.emit('moved'));
      location.on('database', (ok, e) => this.#database(ok, e));
      this.#locations.set(l.id, { key: key(l), location });
      location.start();
    }
  }
}
