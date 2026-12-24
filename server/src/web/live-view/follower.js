import { readSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { frame, VIDEO } from './frames.js';
import { Joiner, lastKey, PACKET, readTables } from './joiner.js';

const BLOCK = PACKET * 5_000;                                     // about 1 MB
const FURTHEST = 64 * BLOCK;                                      // how far back the last full picture is looked for
const KEPT = 24e6;                                                // a camera that sends full pictures too rarely must not fill the memory
const DRIFT = 0.0002;                                             // how much slower the clock of a camera may run than ours: 17 seconds in a day
const JUMP_MS = 3_000;

let streams = 0;
// Reading is done at once and not in the background: the newest second of a file is always in memory, so it takes
// some millionths of a second. In the background it would wait together with files on a network drive that is away.
const shared = Buffer.allocUnsafe(BLOCK);

/**
 * Reads along in the file that a camera is being recorded to, once for all viewers. It never writes and never keeps a
 * file from being moved. `on.begin()`: a new stream begins, `on.piece(frame, {picture, key})`: the next part of it.
 */
export class Follower {
  #dir = null; #on; #log; #handle = null; #name = null; #at = 0; #rest = 0; #keep = Buffer.alloc(PACKET);
  #joiner = null; #tables = null; #busy = false; #looked = 0; #fed = 0; #closed = false; #size = 0; #zero = null; #oldAfter = 0;
  /** The number of the stream, or null while there is none. Another number means that a player must begin anew. */
  stream = null;
  /** Everything since the last full picture, so that a new viewer sees something at once. */
  since = [];
  /** The time of the newest picture, in the unit of MPEG-TS. */
  last = null;
  bytes = 0;

  constructor({ on, log }) { this.#on = on; this.#log = log; }

  get codec() { return this.#tables?.codec ?? null; }
  get sound() { return typeof this.#tables?.sound === 'number'; }
  get reading() { return this.#handle !== null; }

  /** When the time 0 of this stream was, in the clock of this computer, or null. */
  get zero() { return this.#zero?.value ?? null; }

  /** The folder of the recording that runs now, or null. `quietMs`: how long ago the camera sent something. */
  follow(dir, quietMs = 0) {
    if (dir === this.#dir) return;
    this.#oldAfter = quietMs;                                    // what is in the file already is at least this old
    this.#dir = dir;
    this.#name = null;
    this.#end();
  }

  /** Called about 25 times a second. */
  tick(now) {
    if (this.#closed || this.#busy || !this.#dir) return;
    if (this.#handle) {
      try { if (this.#read(now)) { this.#fed = now; return; } } catch (e) { this.#lost(e); return; }
    }
    // Only a pause that is longer than usual can mean that the next file has begun.
    const quiet = now - this.#fed;
    if (quiet < 55 || now - this.#looked < Math.min(400, quiet / 4)) return;
    this.#looked = now;
    this.#busy = true;
    this.#next(now).catch((e) => this.#lost(e)).finally(() => { this.#busy = false; if (this.#closed) this.#release(); });
  }

  close() { this.#closed = true; if (!this.#busy) this.#release(); this.since = []; this.#size = 0; this.stream = null; }

  #release() { const h = this.#handle; this.#handle = null; h?.close().catch(() => {}); }
  #end() { this.#release(); this.#joiner = null; this.#tables = null; this.stream = null; this.since = []; this.last = null; this.#size = 0; this.#rest = 0; this.#zero = null; }
  #lost(e) {
    if (!['ENOENT', 'EBADF'].includes(e.code)) this.#log.warn(e, 'live view lost its place in a recording');
    this.#name = null;
    this.#end();
  }

  async #next() {
    const dir = this.#dir;
    let names;
    try { names = (await readdir(dir)).filter((f) => f.endsWith('.ts')).sort(); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (dir !== this.#dir || this.#closed) return;
    const next = this.#name === null ? names.at(-1) : names.find((f) => f > this.#name);
    if (!next) return;
    const handle = await open(path.join(dir, next), 'r');
    try {
      const { size } = await handle.stat();
      const head = Buffer.alloc(PACKET * 12);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);
      const tables = readTables(head.subarray(0, bytesRead - (bytesRead % PACKET)));
      // The first picture is not written yet, or the camera was changed meanwhile.
      if (!tables || dir !== this.#dir || this.#closed) { handle.close().catch(() => {}); return; }
      if (this.#handle) {
        while (this.#read(Date.now())) { /* what was written between the last look and the end of the file */ }
        this.#release();
      }
      const same = this.#joiner && !this.#joiner.full && tables.codec === this.#tables.codec && (tables.sound === null) === (this.#tables.sound === null);
      let at = 0;
      if (same) this.#joiner.nextFile();
      else {
        this.#end();
        this.#joiner = new Joiner(tables);
        at = this.#name === null ? await this.#newestKey(handle, size, tables.video) : 0;
        if (dir !== this.#dir || this.#closed) { handle.close().catch(() => {}); return; }
      }
      this.#tables = tables;
      this.#handle = handle;
      this.#name = next;
      this.#at = at;
      this.#rest = 0;
    } catch (e) {
      handle.close().catch(() => {});
      throw e;
    }
    this.#read(Date.now());
  }

  async #newestKey(handle, size, video) {
    const end = size - (size % PACKET);
    const block = Buffer.allocUnsafe(BLOCK);
    for (let to = end; to > 0 && end - to < FURTHEST; to -= BLOCK) {
      const from = Math.max(0, to - BLOCK);
      const { bytesRead } = await handle.read(block, 0, to - from, from);
      const key = lastKey(block.subarray(0, bytesRead - (bytesRead % PACKET)), video);
      if (key >= 0) return from + key;
    }
    return end;                                                  // it begins with the next full picture
  }

  /** Reads what was written since the last time. Returns whether there was something. */
  #read(now) {
    if (this.#rest) this.#keep.copy(shared, 0, 0, this.#rest);
    const n = readSync(this.#handle.fd, shared, this.#rest, BLOCK - this.#rest, this.#at);
    if (!n) return false;
    this.#at += n;
    this.bytes += n;
    const all = this.#rest + n;
    const whole = all - (all % PACKET);
    this.#rest = all - whole;
    if (this.#rest) shared.copy(this.#keep, 0, whole, all);
    if (whole) this.#pass(shared.subarray(0, whole), now);
    return true;
  }

  /** Passes on `b`, one part for each picture that begins in it. */
  #pass(b, now) {
    const starts = this.#joiner.push(b);
    if (starts.length) this.#time(starts, now);
    let from = 0;
    if (this.stream === null) {
      const first = starts.findIndex((s) => s.key);
      if (first < 0) return;                                     // nothing can be shown before a full picture
      starts.splice(0, first);
      from = starts[0].at;
      this.stream = streams += 1;
      this.#on.begin();
    }
    const head = starts[0]?.at ?? b.length;
    if (head > from) this.#give(b.subarray(from, head), false, false);
    starts.forEach((s, i) => { this.last = s.time; this.#give(b.subarray(s.at, starts[i + 1]?.at ?? b.length), true, s.key); });
  }

  #give(part, picture, key) {
    const f = frame(VIDEO, this.stream, key ? Buffer.concat([this.#tables.tables, part]) : part, this.last);
    if (key) { this.since = []; this.#size = 0; }
    this.#add(f);
    this.#on.piece(f, { picture, key });
  }

  #add(f) {
    if (this.#size > KEPT) { this.since = []; return; }          // new viewers then wait for the next full picture
    this.since.push(f);
    this.#size += f.length;
    if (this.#size > KEPT) this.since = [];
  }

  /**
   * A picture can't have been made after it came, so the earliest value counts. A camera that falls behind stays behind,
   * and that must be seen for as long as it lasts. Only the slow difference between two clocks is let through.
   */
  #time(starts, now) {
    const { time } = starts.at(-1);
    const value = now - this.#oldAfter - time / 90;
    this.#oldAfter = 0;
    const z = this.#zero;
    const steps = [z?.time ?? starts[0].time, ...starts.map((s) => s.time)];
    // Some cameras set their clock while they send. Then what was known about it is worth nothing.
    const jumped = steps.slice(1).some((x, i) => x < steps[i] || (x - steps[i]) / 90 > JUMP_MS + (z ? now - z.at : 0));
    this.#zero = { value: z && !jumped ? Math.min(z.value + (now - z.at) * DRIFT, value) : value, time, at: now };
  }
}
