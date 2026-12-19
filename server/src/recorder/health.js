/**
 * Decides how a camera is doing. It has no clock of its own: every call says what time it is,
 * so the rules can be tested without waiting.
 */
export const RULES = {
  quietMs: 5_000,             // no data: degraded
  offlineMs: 15_000,          // no data: offline
  goodMs: 60_000,             // good data needed before a camera in trouble counts as healthy again
  dropWindowMs: 10 * 60_000,  // this many drops …
  drops: 3,                   // … in this time: unstable
  windowMs: 10_000,           // the speed is measured over this time
  lowWindows: 3,              // this many slow measurements in a row: degraded
  keepWindows: 30,            // the usual speed is the middle one of the last measurements
};
/** For a camera that sends in pieces of several seconds, such as HLS. */
export const IN_PIECES = { ...RULES, quietMs: 20_000, offlineMs: 45_000, windowMs: 40_000 };

export class Health {
  #rules; #startedAt; #lastData = null; #goodSince = 0; #ended = false; #troubled = false;
  #drops = [];
  #window = null; #speeds = []; #slow = 0;

  constructor(now, rules = RULES) { this.#startedAt = now; this.#rules = rules; }

  get lastData() { return this.#lastData; }

  /** Pictures arrived. `frames` is how many since the last call. */
  data(now, frames) {
    if (this.#ended || this.#lastData === null || now - this.#lastData >= this.#rules.quietMs) {
      this.#goodSince = now;
      this.#window = { at: now, frames: 0 };
    }
    this.#ended = false;
    this.#lastData = now;
    this.#window.frames += frames;
    const ms = now - this.#window.at;
    if (ms >= this.#rules.windowMs) this.#measured(now, (this.#window.frames * 1000) / ms);
  }

  /** FFmpeg ended although nobody asked. Only a camera that worked counts as dropped. */
  ended(now, hadData) {
    this.#ended = true;
    this.#troubled = true;
    if (hadData) this.#drops.push(now);
  }

  #measured(now, speed) {
    const sorted = this.#speeds.toSorted((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length / 2)] ?? 0;
    // Slow measurements are kept too, so a camera that stays slower by choice becomes normal after a while.
    this.#slow = sorted.length >= 6 && speed < usual / 2 ? this.#slow + 1 : 0;
    this.#speeds.push(speed);
    if (this.#speeds.length > this.#rules.keepWindows) this.#speeds.shift();
    this.#window = { at: now, frames: 0 };
  }

  state(now) {
    this.#drops = this.#drops.filter((t) => now - t < this.#rules.dropWindowMs);
    if (this.#lastData === null) return this.#ended || now - this.#startedAt >= this.#rules.offlineMs ? 'offline' : 'unknown';
    const quiet = now - this.#lastData;
    if (this.#ended || quiet >= this.#rules.offlineMs) { this.#troubled = true; return 'offline'; }
    if (this.#slow >= this.#rules.lowWindows) { this.#troubled = true; this.#goodSince = now; }
    if (quiet >= this.#rules.quietMs) this.#troubled = true;
    if (this.#drops.length >= this.#rules.drops) return 'unstable';
    if (quiet >= this.#rules.quietMs) return 'degraded';
    if (this.#troubled && now - this.#goodSince < this.#rules.goodMs) return 'degraded';
    this.#troubled = false;
    return 'healthy';
  }
}
