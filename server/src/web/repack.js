import { spawn } from 'node:child_process';
import { findProgram } from '../shared/programs.js';
import { FileError } from './files.js';

/**
 * Gives old MP4 files to browsers as MPEG-TS, like new recordings. The picture is not converted, and the file stays as it is.
 * Only a few at a time, so that many viewers can't overload the computer. The others wait a moment.
 */
export class Repacker {
  #ffmpegDir; #free; #limitMs; #queue = [];
  /** How many run now, and the most that ever did. */
  running = 0; most = 0;

  constructor({ ffmpegDir, atOnce = 8, limitMs = 30_000 }) { this.#ffmpegDir = ffmpegDir; this.#free = atOnce; this.#limitMs = limitMs; }

  async #enter(gone) {
    if (this.#free > 0) { this.#free -= 1; return true; }
    return new Promise((resolve) => {
      const next = () => { gone.removeEventListener('abort', leave); resolve(true); };
      const leave = () => { this.#queue.splice(this.#queue.indexOf(next), 1); resolve(false); };
      gone.addEventListener('abort', leave, { once: true });
      this.#queue.push(next);
    });
  }

  #leave() { const next = this.#queue.shift(); if (next) next(); else this.#free += 1; }

  /** Writes `file` to `res`. Fails before anything was sent when the file can't be read. `gone` ends it when the browser left. */
  async send(file, res, gone) {
    let ffmpeg;
    try { ffmpeg = findProgram(this.#ffmpegDir, 'ffmpeg.exe'); } catch { throw new FileError(503, 'ffmpeg-missing'); }
    if (gone.aborted || !await this.#enter(gone)) return;
    if (gone.aborted) { this.#leave(); return; }
    this.running += 1;
    this.most = Math.max(this.most, this.running);
    // "-f mov": whatever the file contains, it is read as MP4 and can't lead to other files.
    const child = spawn(ffmpeg, ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mov', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '64k', '-f', 'mpegts', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const kill = () => child.kill('SIGKILL');
    gone.addEventListener('abort', kill, { once: true });
    // It waits for a slow browser, so only the time without any progress counts.
    let timer = setTimeout(kill, this.#limitMs);
    try {
      const ended = new Promise((resolve) => { child.on('error', () => resolve(-1)); child.on('close', (code) => resolve(code)); });
      let sent = false;
      for await (const part of child.stdout) {
        if (!sent) { res.set({ 'Content-Type': 'video/mp2t', 'Cache-Control': 'private, no-store' }); sent = true; }
        clearTimeout(timer);
        if (gone.aborted) break;
        // The browser is slower. It may also leave while we wait, or have left a moment ago.
        if (!res.write(part) && !gone.aborted) await new Promise((resolve) => { res.once('drain', resolve); gone.addEventListener('abort', resolve, { once: true }); });
        timer = setTimeout(kill, this.#limitMs);
      }
      const code = await ended;
      if (gone.aborted) return;
      if (!sent) throw new FileError(422, 'damaged');
      // A part was sent already. Breaking off is the only way to say that the rest is missing.
      if (code === 0) res.end(); else res.destroy();
    } finally {
      clearTimeout(timer);
      gone.removeEventListener('abort', kill);
      this.running -= 1;
      this.#leave();
    }
  }
}
