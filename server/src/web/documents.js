import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { parseRules } from '../shared/alert-rules.js';
import { parseLocations } from '../mover/locations.js';
import { parseSources } from '../recorder/sources.js';
import { ListError } from '../shared/list-file.js';
import { parseDeletion } from '../shared/deletion.js';
import { parseSettings } from '../shared/settings.js';
import { writeWhole } from '../shared/write-whole.js';

/** The change was not saved. `status` and `code` are the answer; `issues` names the fields: [{index, field, code}] */
export class SaveError extends Error {
  constructor(status, code, issues) { super(code); this.status = status; this.code = code; this.issues = issues; }
}

const ID = /^[0-9a-f]{24}$/;
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What changed between two versions, entry by entry: [{what, id, name, fields: [{field, before, after}]}] */
export function differences(kind, before, after) {
  const fieldsOf = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k])).map((field) => ({ field, before: a[field] ?? null, after: b[field] ?? null }));
  if (['settings', 'alerts', 'deletion'].includes(kind)) { const fields = fieldsOf(before ?? {}, after ?? {}); return fields.length ? [{ what: 'changed', id: kind, name: '', fields }] : []; }
  const old = new Map((before ?? []).map((x) => [x.id, x]));
  const list = [];
  for (const x of after ?? []) {
    const o = old.get(x.id);
    old.delete(x.id);
    if (!o) list.push({ what: 'added', id: x.id, name: x.name, fields: [] });
    else if (!same(o, x)) list.push({ what: 'changed', id: x.id, name: x.name, fields: fieldsOf(o, x) });
  }
  return [...list, ...[...old.values()].map((x) => ({ what: 'removed', id: x.id, name: x.name, fields: [] }))];
}

/**
 * Cameras, storage folders and settings. Each is one file in the data folder, which the other parts watch, so recording
 * never depends on the database. The database keeps every version, also of changes that somebody made by hand.
 */
export class Documents {
  #db; #config; #turn = Promise.resolve();

  constructor({ db, config }) { this.#db = db; this.#config = config; }

  #kind(kind) {
    const { dataDir, recorder } = this.#config;
    const list = (parse) => (value, before) => {
      try { return parse(JSON.stringify(value), before ?? []); } catch (e) { if (e instanceof ListError) throw new SaveError(400, 'mistakes', e.issues); throw e; }
    };
    return {
      cameras: { file: path.join(dataDir, 'sources.json'), empty: [], check: list(parseSources) },
      locations: { file: path.join(dataDir, 'locations.json'), empty: [], check: list((json) => parseLocations(json, recorder.workDir)) },
      alerts: { file: path.join(dataDir, 'alerts.json'), empty: {}, check: (value) => { const r = parseRules(value); if (r.issues) throw new SaveError(400, 'mistakes', r.issues); return r.rules; } },
      deletion: { file: path.join(dataDir, 'deletion.json'), empty: parseDeletion({}).rules, check: (value) => { const r = parseDeletion(value); if (r.issues) throw new SaveError(400, 'mistakes', r.issues); return r.rules; } },
      settings: { file: path.join(dataDir, 'settings.json'), empty: {}, check: (value) => { const r = parseSettings(value); if (r.issues) throw new SaveError(400, 'mistakes', r.issues); return r.settings; } },
    }[kind];
  }

  /** Checks a value without saving it. */
  check(kind, value) { return this.#kind(kind).check(value); }

  #inTurn(job) { const r = this.#turn.then(job); this.#turn = r.catch(() => {}); return r; }

  async #load(kind) {
    const k = this.#kind(kind);
    let text = null;
    try { text = await readFile(k.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (text === null) return { value: k.empty, version: 'none', broken: false };
    try {
      return { value: k.check(JSON.parse(text.replace(/^\uFEFF/, ''))), version: hash(text), broken: false };
    } catch (e) {
      if (!(e instanceof SaveError) && !(e instanceof SyntaxError)) throw e;
      return { value: k.empty, version: hash(text), broken: true };
    }
  }

  /** {value, version, broken}. `version` goes back with a change, to notice that somebody else was faster. */
  read(kind) {
    return this.#inTurn(async () => {
      const now = await this.#load(kind);
      await this.#noteOutsideChange(kind, now);
      return now;
    });
  }

  async #noteOutsideChange(kind, now) {
    if (now.broken) return;
    const last = await this.#db.changes.findOne({ kind }, { sort: { _id: -1 } });
    if (last ? last.version === now.version : now.version === 'none') return;
    const changes = differences(kind, last?.value, now.value);
    if (last && !changes.length) return;                         // only the layout of the file is different
    await this.#db.changes.insertOne({ kind, at: new Date(), username: null, value: now.value, version: now.version, changes, outside: true });
  }

  /**
   * Changes one document. `change` gets the present value and returns the new one.
   * `passwords()` gives the ids whose password is changed at the same time. The history says only that.
   */
  save(kind, version, change, by, passwords = () => []) {
    return this.#inTurn(async () => {
      const k = this.#kind(kind);
      const now = await this.#load(kind);
      if (now.broken) throw new SaveError(409, 'file-broken');
      if (version !== now.version) throw new SaveError(409, 'changed-meanwhile');
      await this.#noteOutsideChange(kind, now);
      const value = k.check(await change(structuredClone(now.value)), now.value);
      const changes = differences(kind, now.value, value);
      for (const id of passwords()) {
        let entry = changes.find((x) => x.id === id);
        if (!entry) { entry = { what: 'changed', id, name: value.find((x) => x.id === id)?.name ?? '', fields: [] }; changes.push(entry); }
        if (entry.what === 'changed') entry.fields.push({ field: 'password', before: '•••', after: '•••' });
      }
      if (!changes.length) return now;
      const text = `${JSON.stringify(value, null, 2)}\n`;
      await writeWhole(k.file, text);
      const next = { value, version: hash(text), broken: false };
      await this.#db.changes.insertOne({ kind, at: new Date(), userId: by.userId, username: by.username, value, version: next.version, changes });
      return next;
    });
  }

  async history(kind, before) {
    const older = ID.test(before ?? '') ? { _id: { $lt: new ObjectId(String(before)) } } : {};
    const list = await this.#db.changes.find({ kind, ...older }, { projection: { value: 0, version: 0 } }).sort({ _id: -1 }).limit(50).toArray();
    return list.map(({ _id, at, username, changes, outside }) => ({ id: _id.toHexString(), at, username, changes, outside: outside ?? false }));
  }

  /** Brings back what was there after this change, as a new change with the same checks. */
  async bringBack(kind, id, version, by) {
    const old = typeof id === 'string' && ID.test(id) ? await this.#db.changes.findOne({ _id: new ObjectId(id), kind }) : null;
    if (!old) throw new SaveError(404, 'not-found');
    return this.save(kind, version, () => old.value, by);
  }
}
