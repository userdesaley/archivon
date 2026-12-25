/**
 * How long something was really waited for. The clock of a computer can jump, for example when a virtual machine
 * corrects it, and a sleeping computer doesn't wait at all. So each look adds only the time since the last one, never
 * more than `mostMs`, measured by a clock that nobody sets.
 */
export class Patience {
  #limitMs; #mostMs; #now; #last; #usedMs = 0;

  constructor(limitMs, { mostMs = 10_000, now = () => performance.now() } = {}) { this.#limitMs = limitMs; this.#mostMs = mostMs; this.#now = now; this.#last = now(); }

  get over() {
    const now = this.#now();
    this.#usedMs += Math.min(Math.max(0, now - this.#last), this.#mostMs);
    this.#last = now;
    return this.#usedMs >= this.#limitMs;
  }
}
