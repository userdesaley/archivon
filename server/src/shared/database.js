import { MongoClient, MongoError } from 'mongodb';

const DUPLICATE = 11000;
export const isDuplicate = (e) => e instanceof MongoError && e.code === DUPLICATE;
export const isDatabaseError = (e) => e instanceof MongoError && e.code !== DUPLICATE;

/**
 * The database of Archivon. It may be down at any time: every call then fails after a few seconds,
 * and works again by itself when the database is back.
 *
 * recordings: one entry for each file.
 *   origin    <slug>/<run>/<file> in the working folder. Unique, so a file is never entered twice.
 *   state     indexed (still in the working folder), stored, missing, quarantined,
 *             deleting (hidden already, its file goes next), deleted
 *   work      true while a copy is in the working folder
 *   locationId, relPath, folder   the place in the storage folder, reserved before the file is moved
 */
export class Database {
  #uri; #client = null; #dead = false; #closed = false; #prepared = false;

  constructor(uri) { this.#uri = uri; }

  /**
   * The driver finds a database again that it has reached once. But when the very first attempt fails, for example
   * because Windows started MongoDB later than Archivon, it gives up for good. Then a new client is needed.
   */
  #db() {
    if (!this.#client || (this.#dead && !this.#closed)) {
      const client = new MongoClient(this.#uri, {
        appName: 'archivon', serverSelectionTimeoutMS: 3_000, connectTimeoutMS: 3_000, socketTimeoutMS: 60_000,
        // An entry must be on disk before the working copy of its file is removed.
        writeConcern: { w: 1, journal: true },
      });
      client.on('topologyClosed', () => { if (this.#client === client) this.#dead = true; });
      this.#client = client;
      this.#dead = false;
    }
    return this.#client.db();
  }

  // Always ask for a collection again, and never keep one: it belongs to one client.
  get recordings() { return this.#db().collection('recordings'); }
  get sources() { return this.#db().collection('sources'); }
  get locations() { return this.#db().collection('locations'); }
  get users() { return this.#db().collection('users'); }
  get roles() { return this.#db().collection('roles'); }
  get sessions() { return this.#db().collection('sessions'); }
  get audit() { return this.#db().collection('audit'); }
  /** Every version of the cameras, storage folders and settings. */
  get changes() { return this.#db().collection('changes'); }
  get alerts() { return this.#db().collection('alerts'); }
  /** What the takeover of the old system added, so that it can be taken back. */
  get takeovers() { return this.#db().collection('takeovers'); }
  /** Which cameras a user arranged on the Live screen. */
  get layouts() { return this.#db().collection('layouts'); }
  get throttle() { return this.#db().collection('throttle'); }

  /** Fails when the database can't be used. */
  async ready() {
    if (this.#prepared) { await this.#db().command({ ping: 1 }); return; }
    await this.recordings.createIndexes([
      { key: { origin: 1 }, unique: true },
      { key: { sourceId: 1, startUtc: 1 } },
      { key: { locationId: 1, relPath: 1 }, unique: true, partialFilterExpression: { relPath: { $exists: true } } },
      { key: { locationId: 1, state: 1, endUtc: 1, size: 1 } },
      { key: { locationId: 1, folder: 1 } },
      { key: { work: 1, startUtc: 1 }, partialFilterExpression: { work: true } },
      { key: { locationId: 1, unchecked: 1, _id: 1 }, partialFilterExpression: { unchecked: true } },
      { key: { locationId: 1, slug: 1, state: 1, endUtc: 1, size: 1 } },
      { key: { deletedAt: 1 }, partialFilterExpression: { state: 'deleted' } },
      { key: { missingSince: 1 }, partialFilterExpression: { state: 'missing' } },
    ]);
    await this.changes.createIndex({ kind: 1, _id: -1 });
    await this.layouts.createIndex({ user: 1, name: 1 });
    await this.alerts.createIndexes([{ key: { startedAt: -1 } }, { key: { 'cameras.id': 1, startedAt: -1 } }, { key: { expiresAt: 1 }, expireAfterSeconds: 0 }]);
    this.#prepared = true;
  }

  async version() { return (await this.#db().command({ buildInfo: 1 })).version; }

  async close() { this.#closed = true; await this.#client?.close(); }
}
