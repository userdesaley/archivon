import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const NAME = 'archivon';
const FIRST = 'archivon-setup';                                   // exists only for a moment
const keyFile = (dataDir) => path.join(dataDir, 'state', 'database.key');

/** The address of Archivon's own database with its password, or null while there is none. Never log it. */
export function ownUri({ dataDir, database }) {
  let key;
  try { key = readFileSync(keyFile(dataDir), 'utf8').trim(); } catch { return null; }
  return /^[\w-]{40,}$/.test(key) ? `mongodb://${NAME}:${key}@127.0.0.1:${database.own.port}/${NAME}?authSource=admin` : null;
}

/** Makes the password at the first start. */
export function prepareOwnDatabase(config) {
  if (!existsSync(keyFile(config.dataDir))) {
    mkdirSync(path.dirname(keyFile(config.dataDir)), { recursive: true });
    writeFileSync(keyFile(config.dataDir), `${randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600, flush: true });
  }
  const uri = ownUri(config);
  if (!uri) throw new Error(`the password of the database can not be read: ${keyFile(config.dataDir)}`);
  return uri;
}

const TIMING = { restartMs: [1_000, 5_000, 15_000, 60_000], stopMs: 30_000, askMs: 2_000 };

/**
 * A MongoDB that belongs to Archivon alone. It listens on this computer only and wants a password. The program is the
 * installed one, but the MongoDB service of this computer and its data are never touched.
 * Recording does not wait for it and does not need it.
 */
export class OwnDatabase {
  #config; #log; #timing; #uri; #child = null; #ended = null; #stopping = false; #retry = null; #failures = 0; #prepared = null;

  constructor({ config, log, timing = {} }) { this.#config = config; this.#log = log; this.#timing = { ...TIMING, ...timing }; this.#uri = prepareOwnDatabase(config); }

  get uri() { return this.#uri; }
  get pid() { return this.#child?.pid ?? null; }

  /** Starts it, and resolves when it can be used. */
  async start() {
    await this.#endForgotten();
    this.#launch();
    await this.ready();
  }

  async #ask(uri, command, db = 'admin', timeoutMs = this.#timing.askMs) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: timeoutMs, connectTimeoutMS: timeoutMs });
    try { return await client.db(db).command(command); } finally { await client.close().catch(() => {}); }
  }

  /** After a crash of the supervisor, the database it had started may still run. Only ours accepts our password. */
  async #endForgotten() {
    try { await this.#ask(this.#uri, { ping: 1 }, 'admin', 500); } catch { return; }
    this.#log.warn('a database from before is still running, it is closed first');
    await this.#shutdown();
    for (let i = 0; i < 100; i += 1) {
      try { await this.#ask(this.#uri, { ping: 1 }, 'admin', 200); } catch { return; }
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }

  #launch() {
    const { dataDir, database: { own } } = this.#config;
    const [data, logs] = [path.join(dataDir, 'database'), path.join(dataDir, 'logs')];
    for (const d of [data, logs]) mkdirSync(d, { recursive: true });
    const log = path.join(logs, 'mongod.log');
    try { renameSync(log, path.join(logs, 'mongod.before.log')); } catch { /* the first start */ }
    // Detached: Ctrl+C or the end of the service reaches all programs of a console at the same moment. This one must
    // be the last to go, after everything was entered.
    const child = spawn(own.mongod, ['--dbpath', data, '--port', String(own.port), '--bind_ip', '127.0.0.1', '--auth', '--logpath', log, '--wiredTigerCacheSizeGB', '1', '--setParameter', 'diagnosticDataCollectionEnabled=false'], { windowsHide: true, detached: true, stdio: 'ignore' });
    this.#child = child;
    const begun = Date.now();
    this.#ended = new Promise((resolve) => {
      let over = false;
      const end = (why) => {
        if (over) return;
        over = true;
        this.#child = null;
        resolve();
        if (this.#stopping) return;
        if (Date.now() - begun > 5 * 60_000) this.#failures = 0;
        const { restartMs } = this.#timing;
        const waitMs = restartMs[Math.min(this.#failures, restartMs.length - 1)];
        this.#failures += 1;
        this.#log.error({ why, waitMs, log }, 'the database ended, it is started again');
        this.#retry = setTimeout(() => this.#launch(), waitMs);
      };
      child.on('error', (e) => end(e.message));
      child.on('exit', (code) => end(`code ${code}`));
    });
  }

  /** Waits until it answers. The first time, its only user is made: MongoDB allows that once, from this computer. */
  ready() {
    this.#prepared ??= (async () => {
      for (;;) {
        try { await this.#ask(this.#uri, { ping: 1 }); await this.#removeFirst(); this.#log.info('the database is running'); return; } catch (e) {
          if (this.#stopping) throw e;
          if (e.code === 18) await this.#makeUser();              // it runs, and doesn't know us yet
          else await new Promise((resolve) => { setTimeout(resolve, 200); });
        }
      }
    })();
    return this.#prepared;
  }

  /**
   * MongoDB lets the first user be made without a password, from this computer, and only as an administrator. That one
   * makes the user of Archivon, which may do much less, and is removed. Both have the same password, so a start that was
   * broken off in the middle can be finished by the next one.
   */
  async #makeUser() {
    const { host, password: pwd } = new URL(this.#uri);
    const admin = `mongodb://${FIRST}:${pwd}@${host}/?authSource=admin`;
    try {
      try { await this.#ask(admin, { ping: 1 }); } catch { await this.#ask(`mongodb://${host}/`, { createUser: FIRST, pwd, roles: ['root'] }); }
      try { await this.#ask(admin, { createUser: NAME, pwd, roles: [{ role: 'readWrite', db: NAME }, { role: 'hostManager', db: 'admin' }] }); } catch (e) { if (e.codeName !== 'Location51003') throw e; }
      await this.#ask(admin, { dropUser: FIRST });
    } catch (e) {
      throw new Error(`the database does not accept the password in ${keyFile(this.#config.dataDir)} (${e.codeName ?? e.message})`, { cause: e });
    }
  }

  /** Left over when the first start was broken off at its very last step. */
  async #removeFirst() {
    const { host, password } = new URL(this.#uri);
    const admin = `mongodb://${FIRST}:${password}@${host}/?authSource=admin`;
    try { await this.#ask(admin, { dropUser: FIRST }); } catch { /* it is gone, as it should be */ }
  }

  async #shutdown() { try { await this.#ask(this.#uri, { shutdown: 1, timeoutSecs: 10 }, 'admin', 5_000); } catch { /* it answers by closing the connection */ } }

  async stop() {
    this.#stopping = true;
    clearTimeout(this.#retry);
    const child = this.#child;
    if (!child) return;
    await this.#shutdown();
    let timer;
    const late = await Promise.race([this.#ended.then(() => false), new Promise((resolve) => { timer = setTimeout(resolve, this.#timing.stopMs, true); })]);
    clearTimeout(timer);
    if (late) { this.#log.error('the database did not stop in time, ending it'); child.kill('SIGKILL'); await this.#ended; }
    this.#log.info('the database has stopped');
  }
}
