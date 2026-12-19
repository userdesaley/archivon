import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { israelTime } from '../shared/israel-time.js';

const TOOL = path.join(import.meta.dirname, '..', 'tools', 'backup.js');

/** Is a backup due? Once for each day, after the chosen hour. One that failed is tried again after an hour. */
export function isDue({ lastAt = null, problemAt = null }, hour, now) {
  const { date, stamp } = israelTime(now);
  if (Number(stamp.slice(9, 11)) < hour) return false;
  if (lastAt !== null && israelTime(lastAt).date === date) return false;
  return problemAt === null || now - problemAt >= 3_600_000;
}

/** Makes the backup every night, in a program of its own. A computer that was off at that time makes it later. */
export class BackupClock {
  #config; #file; #log; #timer = null; #child = null;

  constructor({ config, file, log }) { this.#config = config; this.#file = file; this.#log = log; }

  start(everyMs = 60_000) { if (this.#config.backup.dir) this.#timer = setInterval(() => this.look(Date.now()), everyMs); }

  look(now) {
    if (this.#child) return;
    let state = {};
    try { state = JSON.parse(readFileSync(path.join(this.#config.dataDir, 'state', 'backup.json'), 'utf8')); } catch { /* there was none yet */ }
    if (!isDue(state, this.#config.backup.hour, now)) return;
    this.#log.info('the backup begins');
    this.#child = spawn(process.execPath, [TOOL, '--config', this.#file, '--nightly'], { windowsHide: true, stdio: 'ignore' });
    this.#child.on('error', (e) => { this.#child = null; this.#log.error(e, 'the backup could not be started'); });
    this.#child.on('exit', (code) => { this.#child = null; if (code) this.#log.error({ code }, 'the backup failed, see its log'); else this.#log.info('the backup is done'); });
  }

  /** A backup that is broken off leaves a folder that ends with ".part" and nothing else. */
  async stop() {
    clearInterval(this.#timer);
    const child = this.#child;
    if (!child) return;
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    child.kill('SIGKILL');
    await gone;
  }
}
