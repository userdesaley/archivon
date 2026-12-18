import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

// Checking a password takes about a quarter of a second of pure calculation, on purpose. In a thread of its own
// it does not hold up the videos that the same program is delivering.

if (!isMainThread && workerData === 'archivon-passwords') {
  parentPort.on('message', async ({ id, job, args }) => {
    try { parentPort.postMessage({ id, value: await bcrypt[job](...args) }); } catch (e) { parentPort.postMessage({ id, error: e.message }); }
  });
}

export class Passwords {
  #worker = null; #open = new Map(); #next = 0;

  #ask(job, ...args) {
    if (!this.#worker) {
      const worker = new Worker(new URL(import.meta.url), { workerData: 'archivon-passwords' });
      const end = (e) => {
        if (this.#worker === worker) this.#worker = null;
        for (const { reject } of this.#open.values()) reject(e instanceof Error ? e : new Error('the password thread ended'));
        this.#open.clear();
      };
      worker.on('message', ({ id, value, error }) => {
        const { resolve, reject } = this.#open.get(id);
        this.#open.delete(id);
        if (!this.#open.size) worker.unref();                    // it must not keep the program from ending
        if (error) reject(new Error(error)); else resolve(value);
      });
      worker.on('error', end);
      worker.on('exit', end);
      this.#worker = worker;
    }
    this.#worker.ref();
    return new Promise((resolve, reject) => {
      this.#next += 1;
      this.#open.set(this.#next, { resolve, reject });
      this.#worker.postMessage({ id: this.#next, job, args });
    });
  }

  hash(password, cost) { return this.#ask('hash', password, cost); }
  compare(password, hash) { return this.#ask('compare', password, hash); }
}
