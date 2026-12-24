import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ROOT } from '../../shared/paths.js';

const TOOL = path.join(ROOT, 'server', 'native', 'bin', 'ArchivonCards.exe');
export const LIMIT_TIMING = { lookMs: 2_000, keep: 5, calmMs: 30_000, apartMs: 5_000 };
/** Shares of what this computer has, never numbers of pictures or megabits. */
const FULL = { cpu: 0.85, loop: 0.7 };
const TROUBLE = { cpu: 0.95, loop: 0.9 };
const USUAL_MBPS = 4;                                             // for a camera that was not measured yet

/** Measures this computer: how busy its processor, the web part, its memory and its network cards are. */
export class Measure {
  #cpu = null; #loop = performance.eventLoopUtilization(); #child = null; #cards = []; #rest = ''; #log;

  constructor({ log }) { this.#log = log; }

  start() {
    this.#cpu = os.cpus();
    this.#loop = performance.eventLoopUtilization();
    const child = spawn(TOOL, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = child;
    child.on('error', (e) => { this.#log.warn(e, 'the network cards can not be measured'); });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', (d) => { if (this.#child === child) this.#hear(d); });
    child.on('exit', () => { if (this.#child === child) this.#cards = []; });
  }

  stop() { this.#child?.stdin.end(); this.#child?.kill(); this.#child = null; this.#cards = []; this.#rest = ''; }

  #hear(d) {
    const lines = (this.#rest + d).split(/\r?\n/);
    this.#rest = lines.pop();
    for (const line of lines) {
      const now = performance.now();
      try {
        this.#cards = JSON.parse(line).map((c) => {
          const last = this.#cards.find((x) => x.addresses.some((a) => c.addresses.includes(a)));
          const s = last ? (now - last.at) / 1_000 : 0;
          const rate = (key) => (s > 0.5 ? Math.max(0, (c[key] - last[key]) * 8) / s : null);
          return { ...c, at: now, out: rate('sent'), in: rate('received') };
        });
      } catch { /* half a line, the next one comes in two seconds */ }
    }
  }

  /** {cpu, loop, free} as shares from 0 to 1, and cards: [{addresses, speed, out, in, wireless}] in bits a second. */
  look() {
    const now = os.cpus();
    let [busy, all] = [0, 0];
    now.forEach((c, i) => {
      for (const [kind, ms] of Object.entries(c.times)) { const d = ms - (this.#cpu[i]?.times[kind] ?? ms); all += d; if (kind !== 'idle') busy += d; }
    });
    this.#cpu = now;
    const loop = performance.eventLoopUtilization(this.#loop);
    this.#loop = performance.eventLoopUtilization();
    return { cpu: all ? busy / all : 0, loop: loop.utilization, free: os.freemem() / os.totalmem(), cards: this.#cards };
  }
}

/**
 * Decides whether this computer has room for one more live picture. Recording always comes first, so live gets only
 * what is left over.
 */
export class PcLimits {
  #config; #measure; #timing; #timer = null; #last = []; #now = null; #added = new Map(); #badAt = -Infinity; #gaveAt = -Infinity; #clock;

  constructor({ config, log, measure = new Measure({ log }), timing = {}, clock = () => performance.now() }) {
    this.#config = config; this.#measure = measure; this.#timing = { ...LIMIT_TIMING, ...timing }; this.#clock = clock;
  }

  start() { this.#measure.start(); this.#last = []; this.#now = null; this.#timer = setInterval(() => this.look(), this.#timing.lookMs); }
  stop() { clearInterval(this.#timer); this.#timer = null; this.#measure.stop(); this.#now = null; this.#added.clear(); }

  look() {
    this.#last = [...this.#last, this.#measure.look()].slice(-this.#timing.keep);
    const middle = (key) => this.#last.reduce((n, x) => n + x[key], 0) / this.#last.length;
    // One busy second means nothing. Until enough was seen, the processor doesn't count.
    const enough = this.#last.length >= Math.min(3, this.#timing.keep);
    this.#now = { cpu: enough ? middle('cpu') : 0, loop: enough ? middle('loop') : 0, free: this.#last.at(-1).free, cards: this.#last.at(-1).cards };
    // What was opened a moment ago is not in the measurement yet. It counts by what its camera sends.
    const now = this.#clock();
    for (const [card, list] of this.#added) this.#added.set(card, list.filter((x) => now - x.at < 3 * this.#timing.lookMs));
    if (this.#over(FULL, 1)) this.#badAt = now;
  }

  /** Of the memory a third of the usual limit may still be used before open pictures are closed. */
  #over({ cpu, loop }, part) { const n = this.#now; return n !== null && (n.cpu > cpu || n.loop > loop || n.free < (this.#config.live.freeMemory / 100) * part); }

  #card(address) {
    const plain = address.replace(/^::ffff:/, '');
    if (plain === '::1' || plain.startsWith('127.')) return null; // on this computer itself nothing goes through a card
    return this.#now?.cards.find((c) => c.addresses.includes(plain)) ?? null;
  }

  /** null when one more picture fits, or 'network' or 'busy'. `card` is the address the viewer reached. */
  whyNot({ card: address, mbps }) {
    if (this.#clock() - this.#badAt < this.#timing.calmMs) return 'busy';
    const card = this.#card(address);
    if (!card || !(card.speed > 0) || card.out === null) return null;
    // A radio link sends and receives by turns, and really reaches about half of the speed that Windows names.
    const [used, room] = card.wireless ? [card.out + card.in, card.speed / 2] : [card.out, card.speed];
    const added = (this.#added.get(address) ?? []).reduce((n, x) => n + x.mbps, 0);
    return used + (added + (mbps ?? USUAL_MBPS)) * 1e6 > room * (this.#config.live.share / 100) ? 'network' : null;
  }

  opened({ card, mbps }) { this.#added.set(card, [...(this.#added.get(card) ?? []), { at: this.#clock(), mbps: mbps ?? USUAL_MBPS }]); }

  /** Is it so bad that an open picture must go? Not more often than every few seconds, so that each step can show its effect. */
  trouble() {
    const now = this.#clock();
    if (!this.#over(TROUBLE, 1 / 3) || now - this.#gaveAt < this.#timing.apartMs) return false;
    this.#gaveAt = now;
    this.#badAt = now;
    return true;
  }

  status() {
    const n = this.#now;
    const percent = (x) => Math.round(x * 100);
    return {
      limit: n === null ? null : this.#clock() - this.#badAt < this.#timing.calmMs ? 'busy' : n.cards.some((c) => c.out / c.speed > this.#config.live.share / 100) ? 'network' : null,
      cpu: n && percent(n.cpu), memory: n && percent(1 - n.free),
      cards: (n?.cards ?? []).filter((c) => c.speed > 0 && c.out !== null).map((c) => ({ mbps: Math.round(c.speed / 1e6), used: percent(c.out / c.speed), sending: Math.round(c.out / 1e5) / 10 })),
    };
  }
}
