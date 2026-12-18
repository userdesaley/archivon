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
 *   state     indexed (still in the working folder), stored, missing, quarantined
 *   work      true while a copy is in the working folder
 *   locationId, relPath, folder   the place in the storage folder, reserved before the file is moved
 */
export class Database {
  #client; #prepared = null;

  constructor(uri) {
    this.#client = new MongoClient(uri, {
      appName: 'archivon', serverSelectionTimeoutMS: 3_000, connectTimeoutMS: 3_000, socketTimeoutMS: 60_000,
      // An entry must be on disk before the working copy of its file is removed.
      writeConcern: { w: 1, journal: true },
    });
    const db = this.#client.db();
    this.recordings = db.collection('recordings');
    this.sources = db.collection('sources');
    this.locations = db.collection('locations');
    for (const name of ['users', 'roles', 'sessions', 'audit', 'throttle']) this[name] = db.collection(name);
  }

  /** Fails when the database can't be used. */
  async ready() {
    if (this.#prepared) { await this.#client.db().command({ ping: 1 }); return; }
    await this.recordings.createIndexes([
      { key: { origin: 1 }, unique: true },
      { key: { sourceId: 1, startUtc: 1 } },
      { key: { locationId: 1, relPath: 1 }, unique: true, partialFilterExpression: { relPath: { $exists: true } } },
      { key: { locationId: 1, state: 1, endUtc: 1, size: 1 } },
      { key: { locationId: 1, folder: 1 } },
      { key: { work: 1, startUtc: 1 }, partialFilterExpression: { work: true } },
      { key: { missingSince: 1 }, partialFilterExpression: { state: 'missing' } },
    ]);
    this.#prepared = true;
  }

  close() { return this.#client.close(); }
}
