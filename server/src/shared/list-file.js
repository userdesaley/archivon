import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeWhole } from './write-whole.js';

/**
 * Mistakes in a list file. `lines` names the entry and the field of each one, for a person who reads the log.
 * `issues` is the same for the screens: [{index, field, code}]. code: invalid, duplicate, fixed, overlap, one-default
 */
export class ListError extends Error {
  constructor(lines, issues = []) { super(`The file has a mistake:\n${lines.map((l) => `  ${l}`).join('\n')}`); this.lines = lines; this.issues = issues; }
}

/** Reads a JSON list and checks every entry. `what` and `titleOf` name an entry in the messages. */
export function readList(json, schema, what, titleOf) {
  let raw;
  try {
    raw = JSON.parse(json.replace(/^\uFEFF/, ''));               // Notepad may add a mark at the start
  } catch (e) {
    throw new ListError([`not valid JSON: ${e.message}`]);
  }
  if (!Array.isArray(raw)) throw new ListError(['must be a list: [ … ]']);
  const label = (i) => { const title = titleOf(raw[i]); return `${what} ${i + 1}${typeof title === 'string' ? ` (${title.slice(0, 40)})` : ''}`; };
  const lines = [];
  const issues = [];
  const list = [];
  raw.forEach((item, i) => {
    const r = schema.safeParse(item);
    if (r.success) list.push(r.data);
    else for (const issue of r.error.issues) {
      const where = [...issue.path, ...(issue.keys ?? [])];
      lines.push(`${label(i)}: ${where.join('.') || 'entry'}: ${issue.message}`);
      issues.push({ index: i, field: String(where[0] ?? ''), code: 'invalid' });
    }
  });
  const finish = () => { if (lines.length) throw new ListError(lines, issues); return list; };
  finish();
  /** Adds a mistake that concerns several entries. */
  const mistake = (i, field, code, text) => { lines.push(`${i === null ? '' : `${label(i)}: `}${text}`); issues.push({ index: i, field, code }); };
  return { list, label, mistake, finish };
}

/**
 * A list in the data folder that may be changed while Archivon runs: <name>.json.
 * The last list without mistakes is kept in state/, and stays in use when the file is lost or has a mistake.
 */
export class ListFile {
  items = [];
  #file; #lastGood; #name; #parse; #log; #onChange; #onProblem;
  #seen = null; #handled = null;

  constructor({ dataDir, name, parse, log, onChange, onProblem }) {
    this.#file = path.join(dataDir, `${name}.json`);
    this.#lastGood = path.join(dataDir, 'state', `${name}.last-good.json`);
    this.#name = name; this.#parse = parse; this.#log = log; this.#onChange = onChange; this.#onProblem = onProblem;
  }

  async load() {
    await mkdir(path.dirname(this.#lastGood), { recursive: true });
    try {
      this.items = this.#parse(await readFile(this.#lastGood, 'utf8'), []);
    } catch (e) {
      if (e.code !== 'ENOENT') this.#log.warn(e, `the saved list of ${this.#name} could not be read`);
    }
  }

  async check() {
    let text = null;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    this.#onProblem(`${this.#name}-missing`, text === null && this.items.length > 0);
    if (text === null) {
      this.#seen = null;
      this.#handled = null;
      return;
    }
    if (text === this.#handled) return;
    let list;
    try {
      list = this.#parse(text, this.items);
    } catch (e) {
      if (!(e instanceof ListError)) throw e;
      // An editor may be in the middle of saving, so a mistake counts only when it is still there next time.
      if (text !== this.#seen) { this.#seen = text; return; }
      this.#handled = text;
      this.#onProblem(`${this.#name}-invalid`, true);
      this.#log.error({ mistakes: e.lines }, `${this.#name}.json has a mistake, the last good list stays in use`);
      return;
    }
    this.#handled = text;
    this.#onProblem(`${this.#name}-invalid`, false);
    if (JSON.stringify(list) === JSON.stringify(this.items)) return;
    this.items = list;
    this.#log.info({ entries: list.length }, `${this.#name}.json read`);
    this.#onChange();                                            // first, so that a full disk can't stop it
    await writeWhole(this.#lastGood, JSON.stringify(list, null, 2));
  }
}
