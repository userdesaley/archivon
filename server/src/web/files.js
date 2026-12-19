import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { parseLocations } from '../mover/locations.js';

const CHUNK = 256 * 1024;
export const FILE_TIMING = { answerMs: 5_000, listMs: 5_000, againMs: 150, atOnce: 4 };  // atOnce: file operations for each storage folder

/** The file can't be given now. `status` is the answer for the browser. */
export class FileError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

/**
 * A few places for the file operations of one folder. A dead server keeps its places occupied for a long time,
 * so it can't use up the threads that everything else needs.
 */
class Places {
  #free; #queue = [];

  constructor(free) { this.#free = free; }

  /** Runs `job` when there is a place, and fails after `ms`. The place comes back only when the job really ended. */
  run(job, ms, onLate = () => {}) {
    return new Promise((resolve, reject) => {
      let late = false;
      const timer = setTimeout(() => { late = true; reject(new FileError(504, 'storage-slow')); }, ms);
      const begin = () => {
        if (late) { this.#leave(); return; }
        Promise.resolve().then(job).then((value) => { if (late) onLate(value); else resolve(value); }, reject).finally(() => { clearTimeout(timer); this.#leave(); });
      };
      if (this.#free > 0) { this.#free -= 1; begin(); } else this.#queue.push(begin);
    });
  }

  #leave() { const next = this.#queue.shift(); if (next) next(); else this.#free += 1; }
}

/** Gives recordings to browsers, from the working folder or a storage folder. Only reads. */
export class Files {
  #db; #config; #locationStates; #timing; #places = new Map(); #roots = { at: 0, map: new Map() };

  /** `locationStates` gives what the mover said last: Map(id -> state). */
  constructor({ db, config, locationStates, timing = {} }) {
    this.#db = db; this.#config = config; this.#locationStates = locationStates; this.#timing = { ...FILE_TIMING, ...timing };
  }

  #placesOf(key) {
    if (!this.#places.has(key)) this.#places.set(key, new Places(this.#timing.atOnce));
    return this.#places.get(key);
  }

  async #root(id) {
    const now = Date.now();
    if (now - this.#roots.at > this.#timing.listMs) {
      try {
        const list = parseLocations(await readFile(path.join(this.#config.dataDir, 'state', 'locations.last-good.json'), 'utf8'), this.#config.recorder.workDir);
        this.#roots = { at: now, map: new Map(list.map((l) => [l.id, l.root])) };
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        this.#roots = { at: now, map: new Map() };
      }
    }
    return this.#roots.map.get(id) ?? null;
  }

  /** The entry with its camera, or null. Anything that is not an id is simply not found. */
  async entry(id) {
    if (!/^[0-9a-f]{24}$/.test(id)) return null;
    return this.#db.recordings.findOne({ _id: new ObjectId(id) }, { projection: { sourceId: 1, state: 1, work: 1, origin: 1, locationId: 1, relPath: 1, container: 1 } });
  }

  /** The complete path of an old MP4 file, after making sure that it can be opened. null when it is gone. */
  async oldFile(e) {
    if (!['indexed', 'stored'].includes(e.state)) return null;
    const found = await this.#openEntry(e);
    if (!found) return null;
    found.handle.close().catch(() => {});
    return path.join(await this.#root(e.locationId), ...e.relPath.split('/'));
  }

  async #openEntry(e) {
    const places = [];
    // While both copies exist, the one on this computer is faster.
    if (e.work) places.push({ key: 'work', file: path.join(this.#config.recorder.workDir, ...e.origin.split('/')) });
    if (e.relPath) {
      const root = await this.#root(e.locationId);
      const state = this.#locationStates().get(e.locationId);
      // The mover knows which folder is away. Asking it again would only make everybody wait.
      if (root && (state === undefined || state === 'ok' || state === 'unknown')) places.push({ key: e.locationId, file: path.join(root, ...e.relPath.split('/')) });
      else if (!places.length) throw new FileError(503, 'storage-away');
    }
    for (const p of places) {
      const at = this.#placesOf(p.key);
      try {
        const handle = await at.run(() => open(p.file, 'r'), this.#timing.answerMs, (h) => h.close().catch(() => {}));
        return { handle, at };
      } catch (err) {
        if (err.code !== 'ENOENT') throw err instanceof FileError ? err : new FileError(503, 'storage-away');
      }
    }
    return null;
  }

  /** Opens a recording: {size, read(from, to)}, or null when it is gone. */
  async open(id) {
    let found = null;
    // Between reading the entry and opening the file, the mover may have moved it. Then the entry tells the new place.
    for (let i = 0; i < 4 && !found; i += 1) {
      if (i) await new Promise((resolve) => { setTimeout(resolve, this.#timing.againMs); });
      const e = await this.entry(id);
      if (!e || !['indexed', 'stored'].includes(e.state)) return null;
      found = await this.#openEntry(e);
    }
    if (!found) return null;
    const { handle, at } = found;
    const ms = this.#timing.answerMs;
    const close = () => handle.close().catch(() => {});
    try {
      const { size } = await at.run(() => handle.stat(), ms);
      return {
        size, close,
        async* read(from, to) {
          for (let pos = from; pos <= to;) {
            const buffer = Buffer.allocUnsafe(Math.min(CHUNK, to - pos + 1));
            const { bytesRead } = await at.run(() => handle.read(buffer, 0, buffer.length, pos), ms);
            if (!bytesRead) return;
            pos += bytesRead;
            yield buffer.subarray(0, bytesRead);
          }
        },
      };
    } catch (e) {
      close();
      throw e instanceof FileError ? e : new FileError(503, 'storage-away');
    }
  }
}

/** The part of a file a browser asks for: {from, to}, null for all of it, or false when it can't be given. */
export function readRangeHeader(header, size) {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from <= to && from < size ? { from, to } : false;
}
