import { mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const QUARANTINE = '.quarantine';
const SLUG = /^[a-z0-9-]+$/;
const RUN = /^\d{8}T\d{9}Z$/;

const list = async (dir) => { try { return await readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };

/** The folder into which the recorder writes: <slug>/<start of the run>/<file>.ts */
export class WorkFolder {
  #dir;

  constructor(dir) { this.#dir = dir; }

  /** A path inside the folder. `origin` always has forward slashes. */
  path(origin) { return path.join(this.#dir, ...origin.split('/')); }

  /** Every recording, finished or not. Removes folders of earlier runs that are empty. */
  async files() {
    const found = [];
    for (const s of await list(this.#dir)) {
      if (!s.isDirectory() || !SLUG.test(s.name)) continue;
      const runs = (await list(path.join(this.#dir, s.name))).filter((r) => r.isDirectory() && RUN.test(r.name)).map((r) => r.name).sort();
      for (const run of runs) {
        const names = await list(path.join(this.#dir, s.name, run));
        for (const f of names) if (f.isFile() && f.name.endsWith('.ts')) found.push(`${s.name}/${run}/${f.name}`);
        // The newest run may be about to get its first file. rmdir only works on an empty folder.
        if (!names.length && run !== runs.at(-1)) await rmdir(path.join(this.#dir, s.name, run)).catch(() => {});
      }
    }
    return found;
  }

  /** {size, mtimeMs}, or null when the file is gone. */
  async stat(origin) {
    try {
      const { size, mtimeMs } = await stat(this.path(origin));
      return { size, mtimeMs };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }

  /** True while FFmpeg writes the file. Windows does not rename an open file, not even to its own name. */
  async isOpen(origin) {
    try {
      await rename(this.path(origin), this.path(origin));
      return false;
    } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) return true;
      throw e;
    }
  }

  /** Puts a damaged file aside. It is kept. */
  async quarantine(origin) {
    const to = path.join(this.#dir, QUARANTINE, ...origin.split('/'));
    await mkdir(path.dirname(to), { recursive: true });
    await rename(this.path(origin), to);
  }

  async quarantined() {
    try {
      return (await readdir(path.join(this.#dir, QUARANTINE), { recursive: true })).filter((f) => f.endsWith('.ts')).length;
    } catch (e) {
      if (e.code === 'ENOENT') return 0;
      throw e;
    }
  }
}
