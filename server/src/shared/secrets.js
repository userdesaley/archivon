import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writeWhole } from './write-whole.js';

const readText = async (file) => { try { return await readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

/**
 * The passwords of cameras: secrets.json in the data folder, each one encrypted with the key in state/secrets.key.
 * Somebody with only a copy of secrets.json can't read them. Somebody with both files can: Archivon must be able to
 * start when nobody is there to type a password.
 *
 * Only the web server writes. The recorder looks for changes with `load`. Nothing here is ever logged.
 * A secret is {origin, password, end}. It belongs to `origin`, the computer it may be sent to.
 */
export class Secrets {
  /** Some passwords can't be read: the file is damaged, or the key is another one. */
  damaged = false;
  #file; #keyFile; #seen = null; #map = new Map(); #raw = {}; #broken = false; #key = null; #turn = Promise.resolve();

  /** `name`: passwords of storage folders are in a file of their own, with the same key. */
  constructor(dataDir, name = 'secrets') {
    this.#file = path.join(dataDir, `${name}.json`);
    this.#keyFile = path.join(dataDir, 'state', 'secrets.key');
  }

  get(id) { return this.#map.get(id) ?? null; }

  /** Reads the files again if they changed. Returns true when they did. */
  async load() {
    const [text, keyText] = [await readText(this.#file), await readText(this.#keyFile)];
    const seen = `${keyText}\n${text}`;
    if (seen === this.#seen) return false;
    this.#seen = seen;
    const key = Buffer.from(keyText ?? '', 'base64');
    this.#key = key.length === 32 ? key : null;
    this.#raw = {};
    this.#broken = false;
    if (text !== null) {
      try {
        const { version, entries } = JSON.parse(text);
        if (version !== 1 || typeof entries !== 'object' || entries === null) throw new Error('not a list of secrets');
        this.#raw = entries;
      } catch { this.#broken = true; }
    }
    this.#map = new Map();
    for (const [id, entry] of Object.entries(this.#raw)) {
      try { this.#map.set(id, this.#open(id, entry)); } catch { /* counted below */ }
    }
    this.damaged = this.#broken || this.#map.size < Object.keys(this.#raw).length;
    return true;
  }

  /** The id is part of the seal, so an entry can't be moved to another camera. */
  #open(id, { iv, tag, data }) {
    const d = createDecipheriv('aes-256-gcm', this.#key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
    d.setAAD(Buffer.from(id)).setAuthTag(Buffer.from(tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8'));
  }

  #seal(id, secret) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(id));
    const data = Buffer.concat([c.update(JSON.stringify(secret), 'utf8'), c.final()]);
    return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  }

  /** `secrets`: {id: secret, or null to remove it}. `keep`: the ids of all cameras; what belongs to others is removed. */
  change(secrets, keep = null) {
    const r = this.#turn.then(() => this.#change(secrets, keep));
    this.#turn = r.catch(() => {});
    return r;
  }

  async #change(secrets, keep) {
    await this.load();
    const entries = Object.fromEntries(Object.entries(this.#raw).filter(([id]) => (keep === null || keep.includes(id)) && secrets[id] !== null));
    const added = Object.entries(secrets).filter(([, s]) => s !== null);
    if (!added.length && Object.keys(entries).length === Object.keys(this.#raw).length) return;
    await mkdir(path.dirname(this.#keyFile), { recursive: true });
    if (!this.#key) {
      // A damaged key may still be repaired by somebody, so it is kept.
      if (await readText(this.#keyFile) !== null) await rename(this.#keyFile, `${this.#keyFile}.damaged-${Date.now()}`);
      this.#key = randomBytes(32);
      await writeFile(this.#keyFile, `${this.#key.toString('base64')}\n`, { flag: 'wx', mode: 0o600, flush: true });
    }
    if (this.#broken) await rename(this.#file, `${this.#file}.damaged-${Date.now()}`);
    for (const [id, secret] of added) entries[id] = this.#seal(id, secret);
    await writeWhole(this.#file, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
    await this.load();
  }
}
