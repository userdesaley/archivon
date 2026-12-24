import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readdir, readFile, rename, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { writeWhole } from '../shared/write-whole.js';

export const MARKER = '.nvr-location';
const stateFor = (e) => (['EPERM', 'EACCES'].includes(e.code) ? 'no-rights' : 'unreachable');

/** Why a storage folder can't be used: 'unreachable', 'no-rights', 'marker-missing', 'marker-wrong' or 'login-…'. */
export class PlaceError extends Error {
  constructor(state, message) { super(message); this.state = state; }
}

/** The number of this installation. A storage folder belongs to exactly one. */
export async function installationId(dataDir) {
  const file = path.join(dataDir, 'state', 'installation.json');
  try {
    return JSON.parse(await readFile(file, 'utf8')).id;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const id = randomUUID();
  await mkdir(path.dirname(file), { recursive: true });
  await writeWhole(file, `${JSON.stringify({ id })}\n`);
  return id;
}

/**
 * The files of one storage folder, local or on the network. Nothing here can delete a file.
 * Only ENOENT means "not there". A server that is gone gives other codes, such as UNKNOWN.
 */
export class Place {
  #root; #owner; #id; #readOnly;

  /** `readOnly`: a folder of the old system. It has no marker, and nothing is ever written there. */
  constructor({ root, id, installation, readOnly = false }) { this.#readOnly = readOnly; this.#root = root; this.#id = id; this.#owner = installation; }

  get readOnly() { return this.#readOnly; }

  path(rel) { return path.join(this.#root, ...rel.split('/')); }

  /**
   * Makes sure this is the right folder and not, for example, the empty mount point of an unplugged disk.
   * `firstUse`: the folder was never used before, so it may be made and marked.
   */
  async verify(firstUse) {
    if (this.#readOnly) {
      try { await readdir(this.#root); } catch (e) { throw new PlaceError(stateFor(e), `the folder can not be opened (${e.code})`); }
      return;
    }
    let text;
    try {
      if (firstUse) await mkdir(this.#root, { recursive: true });
      else await readdir(this.#root);
      text = await readFile(path.join(this.#root, MARKER), 'utf8');
    } catch (e) {
      const noMarker = e.code === 'ENOENT' && e.syscall === 'open';
      if (!noMarker) throw new PlaceError(stateFor(e), `the folder can not be opened (${e.code})`);
      if (!firstUse) throw new PlaceError('marker-missing', `the file ${MARKER} is missing`);
      await this.mark();
      return;
    }
    let mark = {};
    try { mark = JSON.parse(text); } catch { /* not ours */ }
    // This Archivon used the folder before, and somebody took it off the list and added it again.
    if (firstUse && mark?.installation === this.#owner && mark.location !== this.#id) { await this.mark(); return; }
    if (mark?.location !== this.#id || mark?.installation !== this.#owner) throw new PlaceError('marker-wrong', `${MARKER} belongs to another installation or folder`);
  }

  /**
   * Makes the folder this one's. When it had the marker of another Archivon, that one finds out and writes nothing there
   * any more, so there are never two.
   */
  async mark() {
    this.#mayWrite();
    const mark = { note: 'Archivon keeps recordings here. Do not remove this file.', installation: this.#owner, location: this.#id };
    try {
      await writeWhole(path.join(this.#root, MARKER), `${JSON.stringify(mark, null, 2)}\n`);
    } catch (w) {
      throw new PlaceError(stateFor(w), `the folder can not be written (${w.code})`);
    }
  }

  async space() {
    const s = await statfs(this.#root);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  }

  #mayWrite() { if (this.#readOnly) throw new Error('nothing may be written into a folder of the old system'); }

  async size(rel) {
    try {
      return (await stat(this.path(rel))).size;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  /** {size, writtenMs}, or null when the file is not there. */
  async facts(rel) {
    try {
      const s = await stat(this.path(rel));
      return s.isFile() ? { size: s.size, writtenMs: Math.round(s.mtimeMs) } : null;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  /** The names in a folder. An absent folder is an empty one. */
  async names(rel) {
    try {
      return await readdir(this.path(rel));
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  /** Moves within the same disk. Returns false when it is another disk and the file must be copied. */
  async take(from, rel) {
    this.#mayWrite();
    await mkdir(path.dirname(this.path(rel)), { recursive: true });
    try {
      await rename(from, this.path(rel));
      return true;
    } catch (e) {
      if (e.code === 'EXDEV') return false;
      throw e;
    }
  }

  /** Copies under a temporary name, and gives the copy its real name only when it is complete and on the disk. */
  async copy(from, rel, size) {
    this.#mayWrite();
    const part = `${this.path(rel)}.partial`;
    await copyFile(from, part);
    const handle = await open(part, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
    const copied = (await stat(part)).size;
    if (copied !== size) throw new Error(`the copy has ${copied} bytes instead of ${size}`);
    await rename(part, this.path(rel));
  }
}
