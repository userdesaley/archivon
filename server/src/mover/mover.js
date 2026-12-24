import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Database } from '../shared/database.js';
import { parseDeletion } from '../shared/deletion.js';
import { ListFile } from '../shared/list-file.js';
import { Secrets } from '../shared/secrets.js';
import { AskError } from '../shared/worker.js';
import { printOf, reasonOf, signIn } from './connect.js';
import { Location } from './location.js';
import { parseLocations } from './locations.js';
import { installationId, PlaceError } from './place.js';
import { tryFolder } from './try-folder.js';

const TIMING = { listMs: 2_000, statusMs: 2_000, hangMs: 10 * 60_000 };

/**
 * Moves entered files to the storage folders. All network file work of Archivon is in this program,
 * because a dead server can hold up every file operation of a program for a long time.
 */
export class Mover extends EventEmitter {
  #config; #log; #timing; #locationTiming; #db; #list; #installation; #secrets; #attempt; #space; #rules = null; #rulesText = null;
  #locations = new Map(); #problems = new Set(); #timers = new Set(); #stopping = false;
  #work = Promise.resolve(); #trying = 0;

  constructor({ config, log, timing = {}, locationTiming = {}, attempt = signIn, space }) {
    super();
    this.#space = space; this.#attempt = attempt; this.#secrets = new Secrets(config.dataDir, 'folder-secrets');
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
    await this.#loadSecrets();
    await this.#loadRules();
    await this.#list.load();
    this.#reconcile();
    this.#every(this.#timing.listMs, async () => {
      if (await this.#loadSecrets()) this.#reconcile();
      if (await this.#loadRules()) for (const { location } of this.#locations.values()) location.deletionChanged();
      try { await this.#list.check(); } catch (e) { this.#log.error(e, 'the list of storage folders could not be read'); }
      this.#problem('no-location', !this.#list.items.some((l) => !l.readOnly));
    });
    this.#every(this.#timing.statusMs, () => {
      for (const { location } of this.#locations.values()) {
        // Windows gives up by itself after a while. If it does not, only a new start of this program helps.
        if (location.busySince !== null && Date.now() - location.busySince > this.#timing.hangMs) throw new Error('a storage folder does not answer at all');
      }
      this.emit('status', this.status());
    });
  }

  /** The rules for deleting recordings. With a mistake in them, nothing is deleted. Returns true when they changed. */
  async #loadRules() {
    let text = '{}';
    try { text = await readFile(path.join(this.#config.dataDir, 'deletion.json'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return false; }
    if (text === this.#rulesText) return false;
    this.#rulesText = text;
    let value = null;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* reported below */ }
    this.#rules = parseDeletion(value).rules ?? null;
    this.#problem('deletion-invalid', this.#rules === null);
    if (!this.#rules) this.#log.error('deletion.json has a mistake, nothing is deleted');
    return true;
  }

  /** Returns true when a password changed. */
  async #loadSecrets() {
    try {
      const changed = await this.#secrets.load();
      if (changed && this.#secrets.damaged) this.#log.error('some passwords of network folders can not be read, they must be entered again');
      return changed;
    } catch (e) { this.#log.error(e, 'the passwords of network folders can not be read'); return false; }
  }

  entered() { for (const { location } of this.#locations.values()) location.kick(); }

  async stop() {
    this.#stopping = true;
    for (const t of this.#timers) clearTimeout(t);
    await this.#reconcile();
    await this.#db?.close();
  }

  status() { return { problems: [...this.#problems], locations: [...this.#locations.values()].map(({ location }) => location.status()) }; }

  /** Whether a folder could be used. A dead server takes long to answer, so only a few at a time. */
  async tryFolder({ root, readOnly, login, secret }) {
    if (this.#trying >= 3) throw new AskError('busy');
    this.#trying += 1;
    try {
      if (login && secret) {
        const reason = reasonOf(await this.#attempt({ share: secret.origin, user: login, password: secret.password, fresh: true }));
        if (reason && reason !== 'login-other') return { exists: false, readable: false, writable: false, total: null, free: null, marker: null, login: reason };
      }
      return await tryFolder(root, { installation: this.#installation, readOnly }); } finally { this.#trying -= 1; }
  }

  #location(id) {
    const x = this.#locations.get(id)?.location;
    if (x?.status().state !== 'ok') throw new AskError('folder-not-ready');
    return x;
  }

  async adopt(id) {
    const x = this.#locations.get(id)?.location;
    if (!x) throw new AskError('folder-not-ready');
    try { await x.adopt(); } catch (e) { if (e instanceof PlaceError) throw new AskError('folder-not-ready'); throw e; }
  }

  confirmDeletion(id) { return this.#location(id).confirmDeletion(); }
  /** Somebody marked recordings on the screen. */
  marked() { for (const { location } of this.#locations.values()) location.deletionChanged(); }
  find(id) { this.#location(id).find(); }
  compare(id) { this.#location(id).compare(); }
  confirmMissing(id, token) { return this.#location(id).confirmMissing(token); }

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
    const key = (l) => JSON.stringify([l, ids, printOf(this.#secrets.get(l.id))]);
    const wanted = new Map(items.map((l) => [l.id, key(l)]));
    const gone = [...this.#locations].filter(([id, x]) => x.key !== wanted.get(id));
    await Promise.all(gone.map(([, x]) => x.location.stop()));
    for (const [id] of gone) this.#locations.delete(id);
    if (this.#stopping) return;
    for (const l of items) {
      if (this.#locations.has(l.id)) continue;
      const location = new Location({ location: l, others: ids.filter((id) => id !== l.id), installation: this.#installation, db: this.#db, log: this.#log, config: this.#config, timing: this.#locationTiming, secret: this.#secrets.get(l.id), attempt: this.#attempt, rules: () => this.#rules, space: this.#space });
      location.on('moved', () => this.emit('moved'));
      location.on('database', (ok, e) => this.#database(ok, e));
      this.#locations.set(l.id, { key: key(l), location });
      location.start();
    }
  }
}
