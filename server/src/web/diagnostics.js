import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readAddress } from '../shared/camera-address.js';
import { SLUG, VERSION } from '../shared/paths.js';
import { settingsOf } from '../shared/settings.js';

const TAIL = 256 * 1024;
const FILE = new RegExp(`^${SLUG}-([a-z0-9-]+)\\.(\\d+)\\.log$`);

/** The logs of the parts and cameras: Map name -> newest file. A name from a user is only ever looked up in here. */
async function logFiles(dataDir) {
  const dir = path.join(dataDir, 'logs');
  const newest = new Map();
  for (const f of await readdir(dir).catch(() => [])) {
    const [, name, n] = f.match(FILE) ?? [];
    if (name && !(newest.get(name)?.n > Number(n))) newest.set(name, { n: Number(n), file: path.join(dir, f) });
  }
  return new Map([...newest].sort(([a], [b]) => a.localeCompare(b)).map(([name, { file }]) => [name, file]));
}

/** The last lines of a log, newest first: [{at, level, text, more}] */
async function lastLines(file, count) {
  const { size } = await stat(file);
  const handle = await open(file, 'r');
  let text;
  try {
    const from = Math.max(0, size - TAIL);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(size, TAIL)), 0, Math.min(size, TAIL), from);
    text = buffer.toString('utf8', 0, bytesRead);
    if (from > 0) text = text.slice(text.indexOf('\n') + 1);
  } finally {
    await handle.close();
  }
  return text.split('\n').filter(Boolean).slice(-count).reverse().map((line) => {
    try {
      const { time, level, msg, part: _, pid: __, err, ...more } = JSON.parse(line);
      void _; void __;
      return { at: time, level, text: msg ?? '', more: { ...more, ...(err ? { error: err.message ?? String(err), code: err.code } : {}) } };
    } catch {
      return { at: null, level: 'info', text: line.slice(0, 500), more: {} };
    }
  });
}

/** Takes out of a text what must not leave the house: addresses, names of users, and the database. */
export function redact(text, words) {
  let out = text.replace(/mongodb(?:\+srv)?:\/\/[^\s"']+/gi, '[database]').replace(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[address]')
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{1,4}(?![\w:])/gi, '[address]').replace(/([a-z]:(?:\\\\?|\/)users(?:\\\\?|\/))[^\\/"\s]+/gi, '$1[user]').replace(/\\\\(?:\\\\)?[^\\/\s"]+(?=\\)/g, '\\\\[server]');
  for (const w of [...new Set(words)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${RegExp.escape?.(w) ?? w.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu'), '[user]');
  }
  return out;
}

/** What somebody needs to find a fault: the parts, versions, and logs. */
export class Diagnostics {
  #c; #versions = null;

  constructor(c) { this.#c = c; }

  async versions() {
    const mongodb = await this.#c.db.version().catch(() => null);
    this.#versions ??= await this.#c.ask('recorder', 'versions').catch(() => null);
    const { certificate, backup } = this.#c.getState().own ?? {};
    return { certificate: certificate ?? null, backup: backup ?? null, archivon: VERSION, node: process.versions.node, ffmpeg: this.#versions?.ffmpeg ?? null, mongodb, windows: `${os.version()} ${os.release()}`, memoryGb: Math.round(os.totalmem() / 1e9), freeMemoryGb: Math.round(os.freemem() / 1e8) / 10, processors: os.cpus().length, computerUpS: Math.round(os.uptime()) };
  }

  /** The names of the logs that this user may read. The log of a part names every camera, so it is not for limited users. */
  async names(user) {
    const all = [...(await logFiles(this.#c.config.dataDir)).keys()];
    if (user.groups === null) return all;
    const seen = (await this.#c.documents.read('cameras')).value.filter((x) => x.groups.some((g) => user.groups.includes(g))).map((x) => `source-${x.slug}`);
    return all.filter((n) => seen.includes(n));
  }

  async log(user, name) {
    if (!(await this.names(user)).includes(name)) return null;
    return lastLines((await logFiles(this.#c.config.dataDir)).get(name), 200);
  }

  async report(status) {
    const { db, config, documents } = this.#c;
    const [versions, cameras, users, files] = await Promise.all([this.versions(), documents.read('cameras'), db.users.find({}, { projection: { username: 1, name: 1 } }).toArray(), logFiles(config.dataDir)]);
    const slugs = new Map(cameras.value.map((x) => [x.id, x.slug]));
    const title = (t) => ['', `=== ${t} ===`];
    const json = (x) => JSON.stringify(x);
    const lines = [
      `Archivon report, ${new Date().toISOString()}`, 'Addresses, user names and the database were taken out.',
      ...title('versions'), ...Object.entries(versions).map(([k, v]) => `${k}: ${typeof v === 'object' ? json(v) : v}`),
      ...title('parts'), ...status.parts.map(json),
      ...title('problems'), json([...status.recording.problems, ...(status.storage?.problems ?? [])]),
      ...title('cameras'), ...status.recording.cameras.map(({ id, name: _, ...x }) => { void _; return `${slugs.get(id) ?? id}: ${json(x)}`; }),
      ...title('camera settings'), ...cameras.value.map(({ id: _, name: __, address: ___, url, user, networkCard, ...x }) => { void _; void __; void ___; return json({ ...x, scheme: url && readAddress(url)?.scheme, login: user !== undefined, networkCard: Boolean(networkCard) }); }),
      ...title('storage'), ...(status.storage?.locations ?? []).map(json), json({ waiting: status.storage?.waiting, quarantine: status.storage?.quarantine }),
      ...title('settings'), json(settingsOf(config)),
    ];
    for (const [name, file] of files) {
      const list = await lastLines(file, name.startsWith('source-') ? 30 : 200).catch(() => []);
      lines.push(...title(`log ${name}, newest first`), ...list.map((l) => `${l.at} ${l.level} ${l.text}${Object.keys(l.more).length ? ` ${json(l.more)}` : ''}`));
    }
    return `${redact(lines.join('\n'), [...users.flatMap((u) => [u.username, u.name]), ...cameras.value.flatMap((x) => [x.user, x.url && readAddress(x.url)?.host, x.url && readAddress(x.url)?.end.slice(1)])])}\n`;
  }
}
