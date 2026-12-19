import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** When the last backup was made. The backup is a program of its own and notes it in a file. */
export class BackupState {
  #file; #since; #read = { at: 0, value: null };

  constructor({ dataDir }) { this.#file = path.join(dataDir, 'state', 'backup.json'); this.#since = Date.now(); }

  /** {lastAt, problem, dir}. Before the first backup, the time counts from the start of this program. */
  status(now = Date.now()) {
    if (now - this.#read.at > 5_000) {
      let value = {};
      try { statSync(this.#file); value = JSON.parse(readFileSync(this.#file, 'utf8')); } catch { /* there was none yet */ }
      this.#read = { at: now, value };
    }
    const { lastAt = null, problem = null, folder = null } = this.#read.value;
    return { lastAt: lastAt ?? this.#since, never: lastAt === null, problem, folder };
  }
}
