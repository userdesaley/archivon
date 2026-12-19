import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';

export const DEFAULT_TIMING = {
  heartbeatMs: 5_000,                                // how often a worker reports
  silentMs: 15_000,                                  // silence after which it counts as frozen
  startMs: 90_000,                                   // the same while it starts, which can be slow on a busy computer
  restartMs: [1_000, 2_000, 5_000, 10_000, 30_000],  // wait before each new try
  healthyMs: 5 * 60_000,                             // normal work after which the waits start again from the first
};

/**
 * Starts the workers, restarts the ones that fail, and stops them in order.
 * Emits 'change' with the new status whenever a worker changes state.
 *
 * `workers` is in starting order: {name, entry, stopMs, wantsStatus?, env?}. They stop in the order of `stopOrder`.
 */
export class Supervisor extends EventEmitter {
  #config; #log; #timing; #stopOrder;
  #workers = new Map();
  #watch = null;
  #lastCheck = 0;
  #stopped = null;

  constructor({ config, log, workers, stopOrder, timing = {} }) {
    super();
    this.#config = config;
    this.#log = log;
    this.#timing = { ...DEFAULT_TIMING, ...timing };
    this.#stopOrder = stopOrder;
    for (const w of workers) {
      this.#workers.set(w.name, {
        ...w, state: 'stopped', child: null, lastSeen: 0, failures: 0, restarts: 0,
        nextTryAt: null, retry: null, healthy: null,
      });
    }
  }

  start() {
    for (const w of this.#workers.values()) this.#launch(w);
    this.#lastCheck = Date.now();
    this.#watch = setInterval(() => this.#findFrozen(), Math.ceil(this.#timing.silentMs / 5));
  }

  /** Plain data, safe to show on the status page. */
  status() {
    return [...this.#workers.values()].map((w) => ({
      name: w.name,
      state: w.state,
      pid: w.child?.pid ?? null,
      restarts: w.restarts,
      nextTryAt: w.nextTryAt,
    }));
  }

  /** Stops every worker. Calling it again returns the same promise. */
  stop() {
    this.#stopped ??= this.#stopAll();
    return this.#stopped;
  }

  #setState(w, state) {
    w.state = state;
    const status = this.status();
    for (const other of this.#workers.values()) {
      if (other.wantsStatus) this.#send(other, { type: 'status', status });
    }
    this.emit('change', status);
  }

  #send(w, msg) {
    if (w.child?.connected) w.child.send(msg, () => {});        // it may be gone already; its exit is handled below
  }

  #launch(w) {
    w.nextTryAt = null;
    w.lastSeen = Date.now();
    const child = fork(w.entry, w.args ?? [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...w.env } });
    w.child = child;
    let ended = false;
    const onEnd = (why) => {
      if (ended) return;
      ended = true;
      w.child = null;
      clearTimeout(w.healthy);
      this.#ended(w, why);
    };
    child.on('error', (e) => { if (child.pid === undefined) onEnd(`could not start: ${e.message}`); });
    child.on('exit', (code, signal) => onEnd(signal ? `ended by ${signal}` : `ended with code ${code}`));
    child.on('message', (msg) => this.#message(w, child, msg));
    this.#setState(w, 'starting');
    this.#send(w, { type: 'init', config: this.#config, heartbeatMs: this.#timing.heartbeatMs });
  }

  #message(w, child, msg) {
    if (child !== w.child) return;
    w.lastSeen = Date.now();
    if (msg.type === 'event') {
      if (msg.to === 'supervisor') { if (msg.name === 'ask') this.#answer(w, msg.data); return; }
      const other = this.#workers.get(msg.to);
      if (other) this.#send(other, { type: 'event', name: msg.name, data: msg.data });
      return;
    }
    if (msg.type !== 'ready' || w.state !== 'starting') return;
    this.#log.info({ worker: w.name, workerPid: child.pid }, 'worker is running');
    w.healthy = setTimeout(() => { w.failures = 0; }, this.#timing.healthyMs);
    this.#setState(w, 'running');
  }

  #answer(w, { id, name, data }) {
    const reply = (more) => this.#send(w, { type: 'event', name: 'answer', data: { id, ...more } });
    const part = name === 'restart-part' ? this.#workers.get(data.part) : null;
    if (!part) reply({ code: 'not-found' });
    else if (part.state !== 'running' || this.#stopped) reply({ code: 'busy' });
    else { reply({ value: {} }); this.#restart(part); }
  }

  /** Stops one worker properly and starts it again. This was asked for, so it doesn't count as a failure. */
  #restart(w) {
    this.#log.info({ worker: w.name }, 'restart was asked for');
    w.asked = true;
    this.#stopOne(w);
  }

  #ended(w, why) {
    if (this.#stopped) {
      this.#setState(w, 'stopped');
      return;
    }
    if (w.asked) {
      w.asked = false;
      w.retry = setTimeout(() => this.#launch(w), 0);
      return;
    }
    const waits = this.#timing.restartMs;
    const wait = waits[Math.min(w.failures, waits.length - 1)];
    w.failures += 1;
    w.restarts += 1;
    w.nextTryAt = Date.now() + wait;
    this.#log.error({ worker: w.name, why, waitMs: wait }, 'worker stopped unexpectedly');
    w.retry = setTimeout(() => this.#launch(w), wait);
    this.#setState(w, 'restarting');
  }

  #findFrozen() {
    const now = Date.now();
    const { silentMs } = this.#timing;
    // If this check itself is late, the whole computer was asleep or stuck. The workers are not to blame.
    const late = now - this.#lastCheck > silentMs / 2;
    this.#lastCheck = now;
    for (const w of this.#workers.values()) {
      if (!w.child || this.#stopped || w.asked) continue;         // a worker that stops is watched by #stopOne
      if (late) {
        w.lastSeen = now;
      } else if (now - w.lastSeen > (w.state === 'starting' ? Math.max(silentMs, this.#timing.startMs) : silentMs)) {
        this.#log.error({ worker: w.name, silentMs: now - w.lastSeen }, 'worker is frozen, ending it');
        w.lastSeen = now;
        w.child.kill('SIGKILL');
      }
    }
  }

  async #stopAll() {
    clearInterval(this.#watch);
    for (const w of this.#workers.values()) {
      clearTimeout(w.retry);
      clearTimeout(w.healthy);
      w.nextTryAt = null;
      if (!w.child) w.state = 'stopped';
    }
    for (const name of this.#stopOrder) await this.#stopOne(this.#workers.get(name));
  }

  async #stopOne(w) {
    const { child } = w;
    if (!child) return;
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    this.#setState(w, 'stopping');
    this.#send(w, { type: 'shutdown' });
    const limit = setTimeout(() => {
      this.#log.warn({ worker: w.name, afterMs: w.stopMs }, 'worker did not stop in time, ending it');
      child.kill('SIGKILL');
    }, w.stopMs);
    await gone;
    clearTimeout(limit);
    this.#log.info({ worker: w.name }, 'worker stopped');
  }
}
