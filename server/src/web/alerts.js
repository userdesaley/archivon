import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseRules, RULES, rulesWith } from '../shared/alert-rules.js';
import { maySee } from '../shared/permissions.js';
import { writeWhole } from '../shared/write-whole.js';

const S = 1000;
const MINUTE = 60 * S;
const DAY = 24 * 60 * MINUTE;
export const TIMES = {
  tickMs: 5 * S,
  quietMs: 3 * MINUTE,        // after a start, because cameras need time to connect
  goneMs: 2 * MINUTE,         // a problem must be gone this long before its alert ends
  againMs: 30 * MINUTE,       // a problem that returns within this time continues its alert
  togetherMs: MINUTE,         // cameras that fail within this time share one alert
  hourMs: MINUTE,             // how often the recorded minutes are looked at
};
const FRESH_MS = { cameras: 10 * S, indexing: 45 * S, storage: 45 * S };
const MOST = 500;                                                 // old ones that nobody ever checked off are then only in the database

/** These need a person. A camera that is just not there has no cause. */
const REFUSED = new Set(['login', 'camera-full', 'not-found', 'certificate', 'codec', 'password-missing', 'type-missing', 'no-video', 'port-in-use', 'network-card']);
const BROKEN = ['ffmpeg-missing', 'work-folder', 'ffprobe-missing'];
const MISTAKES = ['sources-invalid', 'sources-missing', 'secrets-damaged', 'locations-invalid', 'locations-missing', 'deletion-invalid'];

/**
 * Notices problems and keeps the alerts about them. Nothing is sent anywhere: the screens ask.
 * Everything that is open or not checked off is in a file of this computer, so it works without the database too.
 * The database has the whole list, and gets later what it missed.
 *
 * An alert: {id, rule, level, key, name, detail, since, startedAt, endedAt, times, checkedAt, checkedBy, cameras}
 * `cameras` is null when it is not about cameras. Otherwise each camera in it has its own since, endedAt, checkedAt and
 * checkedBy, because somebody who sees only some cameras can check off only those.
 */
export class Alerts {
  #file; #rulesFile; #db; #log; #config; #getState; #getHour; #times;
  #alerts = []; #pauses = []; #dirty = new Set();
  #rules = rulesWith({}); #rulesText = null;
  #startedAt = null; #pending = new Map(); #gone = new Map(); #on = new Map();
  #restarts = {}; #damaged = []; #hour = null; #hourAt = 0;
  #timer = null; #work = Promise.resolve(); #saved = ''; #databaseLost = false; #loaded = false;

  constructor({ config, db, log, getState, getHour, times = {} }) {
    this.#config = config; this.#db = db; this.#log = log; this.#getState = getState; this.#getHour = getHour;
    this.#times = { ...TIMES, ...times };
    this.#file = path.join(config.dataDir, 'state', 'alerts.json');
    this.#rulesFile = path.join(config.dataDir, 'alerts.json');
  }

  async start() {
    await this.load();
    const run = async () => {
      try { await this.tick(Date.now()); } catch (e) { this.#log.error(e, 'the alerts could not be updated'); }
      if (this.#timer !== false) this.#timer = setTimeout(run, this.#times.tickMs);
    };
    this.#timer = setTimeout(run, this.#times.tickMs);
  }

  async stop() {
    clearTimeout(this.#timer);
    this.#timer = false;
    await this.#work;
  }

  async load() {
    if (this.#loaded) return;
    this.#loaded = true;
    try {
      const { alerts, pauses, dirty, restarts } = JSON.parse(await readFile(this.#file, 'utf8'));
      if (![alerts, pauses, dirty].every(Array.isArray)) throw new Error('not a list of alerts');
      this.#alerts = alerts; this.#pauses = pauses; this.#dirty = new Set(dirty); this.#restarts = restarts ?? {};
      return;
    } catch (e) {
      if (e.code !== 'ENOENT') this.#log.error(e, 'the file with the open alerts is damaged, they are read from the database');
    }
    try {
      const list = await this.#db?.alerts.find({ $or: [{ endedAt: null }, { done: false }] }).sort({ startedAt: -1 }).limit(MOST).toArray() ?? [];
      this.#alerts = list.reverse().map(({ _id, expiresAt: _, done: __, ...a }) => { void _; void __; return { id: _id, ...a }; });
    } catch { /* then the problems that are still there make new alerts */ }
  }

  // --- finding problems

  /** The problems that are there now: {key: {rule, camera?, name?, detail?}}, and which reports are too old to say anything. */
  #look(now) {
    const { parts, reports, own = {} } = this.#getState();
    const found = new Map();
    const fresh = (name) => reports[name] !== undefined && now - reports[name].at < FRESH_MS[name];
    const add = (rule, id, more = {}) => found.set(`${rule} ${id}`, { rule, ...more });
    const old = new Set(Object.keys(FRESH_MS).filter((name) => !fresh(name)));

    const problems = [];
    if (fresh('cameras')) {
      problems.push(...reports.cameras.problems);
      for (const c of reports.cameras.cameras) {
        const camera = { id: c.id, name: c.name, groups: c.groups ?? [] };
        const working = !['off', 'paused', 'unknown'].includes(c.state);
        if (!working) this.#on.delete(c.id); else if (!this.#on.has(c.id)) this.#on.set(c.id, now);
        if (c.state === 'offline') add(REFUSED.has(c.cause) ? 'camera-refused' : 'camera-offline', c.id, { camera, detail: c.cause ?? null });
        else if (c.state === 'unstable' || c.state === 'degraded') add('camera-unstable', c.id, { camera, detail: null });
      }
      const ids = new Set(reports.cameras.cameras.map((c) => c.id));
      for (const id of this.#on.keys()) if (!ids.has(id)) this.#on.delete(id);
      this.#findMissing(reports.cameras.cameras, now, add);
    }
    if (fresh('indexing')) {
      const { waiting, quarantine } = reports.indexing;
      problems.push(...reports.indexing.problems);
      if (waiting?.files && this.#rules['files-waiting'] !== false && waiting.oldestMs >= this.#rules['files-waiting'] * MINUTE) add('files-waiting', '', { detail: String(waiting.files), at: 0 });
      this.#damaged = [...this.#damaged.filter((x) => now - x.at < 60 * MINUTE && x.n <= quarantine), { at: now, n: quarantine }];
      const more = quarantine - this.#damaged[0].n;
      if (this.#rules['damaged-files'] !== false && more >= this.#rules['damaged-files']) add('damaged-files', '', { detail: String(more), at: 0 });
    }
    if (fresh('storage')) {
      problems.push(...reports.storage.problems);
      for (const l of reports.storage.locations) {
        if (!['ok', 'unknown'].includes(l.state)) add('folder-unavailable', l.id, { name: l.name, detail: l.state });
        if (l.deletion?.on && l.deletion.why) add('deletion-stopped', l.id, { name: l.name, detail: l.deletion.why });
        for (const w of l.warnings) add(w === 'too-many-missing' ? 'many-missing' : 'folder-space', `${l.id} ${w}`, { name: l.name, detail: w });
      }
    }
    for (const p of new Set(problems)) {
      if (p === 'disk-full') add('recording-paused', p);
      else if (BROKEN.includes(p)) add('recorder-broken', p, { detail: p });
      else if (p === 'database') add('database', p);
      else if (MISTAKES.includes(p)) add('list-mistake', p, { detail: p });
    }
    const { certificate, backup } = own;
    if (certificate && this.#rules.certificate !== false) {
      const days = certificate.validTo === null ? null : Math.floor((certificate.validTo - now) / DAY);
      if (certificate.problem) add('certificate', '', { detail: certificate.problem });
      else if (days !== null && days < this.#rules.certificate) add('certificate', '', { detail: String(days) });
    }
    if (backup && this.#rules.backup !== false && now - backup.lastAt > this.#rules.backup * 60 * MINUTE) add('backup', '', { detail: backup.problem });
    for (const p of parts) {
      const r = this.#restarts[p.name] ?? { last: p.restarts, times: [] };
      // A smaller number means that all of Archivon was started again.
      const times = [...(p.restarts < r.last ? [] : r.times), ...Array.from({ length: Math.max(0, p.restarts - r.last) }, () => now)].filter((at) => now - at < 10 * MINUTE);
      this.#restarts[p.name] = { last: p.restarts, times };
      if (this.#rules['part-failing'] !== false && times.length >= this.#rules['part-failing']) add('part-failing', p.name, { detail: p.name, at: 0 });
    }
    return { found, old };
  }

  /** Cameras that look healthy, and still have minutes missing. What another alert explains is not told twice. */
  #findMissing(cameras, now, add) {
    if (!this.#hour) return;
    const explained = (a, id) => (a.endedAt ?? now) > now - 65 * MINUTE && (a.cameras ? a.rule !== 'camera-missing' && a.cameras.some((c) => c.id === id) : ['recording-paused', 'recorder-broken', 'part-failing', 'database', 'files-waiting'].includes(a.rule));
    for (const h of this.#hour.cameras) {
      const c = cameras.find((x) => x.id === h.id);
      // Only after it was on for the whole time that is looked at.
      if (c?.state !== 'healthy' || h.expected === null || !(now - (this.#on.get(h.id) ?? now) > 63 * MINUTE)) continue;
      const missing = h.expected - h.minutes;
      if (this.#rules['camera-missing'] !== false && missing >= this.#rules['camera-missing'] && !this.#alerts.some((a) => explained(a, h.id))) add('camera-missing', h.id, { camera: { id: c.id, name: c.name, groups: c.groups ?? [] }, detail: String(Math.round(missing)), at: 0 });
    }
  }

  #sourceOf(key) {
    const rule = key.split(' ')[0];
    if (rule.startsWith('camera-') || rule === 'recording-paused') return ['cameras'];
    if (rule.startsWith('folder-') || ['many-missing', 'deletion-stopped'].includes(rule)) return ['storage'];
    if (['files-waiting', 'damaged-files'].includes(rule)) return ['indexing'];
    if (['part-failing', 'certificate', 'backup'].includes(rule)) return [];
    return ['cameras', 'indexing', 'storage'];
  }

  /** Looks once, at the moment `now`. Everything that takes time is done afterwards. */
  tick(now) {
    const r = this.#work.then(async () => {
      this.#startedAt ??= now;
      await this.#readRules();
      if (this.#getHour && now - this.#hourAt >= this.#times.hourMs) {
        this.#hourAt = now;
        this.#hour = await this.#getHour().catch(() => null);
      }
      this.#pauses = this.#pauses.filter((p) => p.until > now);
      const { found, old } = this.#look(now);
      for (const key of this.#pending.keys()) if (!found.has(key) && !this.#sourceOf(key).some((s) => old.has(s))) this.#pending.delete(key);
      for (const [key, p] of found) {
        this.#gone.delete(key);
        if (!this.#pending.has(key)) this.#pending.set(key, now);
        if (this.#refresh(key, p)) continue;
        const rule = this.#rules[p.rule];
        const since = this.#pending.get(key);
        // Where the number is not a time, reaching it is enough.
        if (rule === false || now - since < (p.at ?? (RULES[p.rule].unit === 'minutes' ? rule * MINUTE : 0)) || now - this.#startedAt < this.#times.quietMs || this.#isPaused(p)) continue;
        this.#begin(key, p, since, now);
      }
      this.#end(found, old, now);
      this.#forget(now);
      await this.#save();
    });
    this.#work = r.catch(() => {});
    return r;
  }

  /** The open place of this problem in an alert: the alert itself, or the camera in it. */
  #open(key) {
    for (const a of this.#alerts) {
      if (a.endedAt !== null) continue;
      if (!a.cameras) { if (a.key === key) return { a, x: a }; continue; }
      const x = a.cameras.find((c) => `${a.rule} ${c.id}` === key && c.endedAt === null);
      if (x) return { a, x };
    }
    return null;
  }

  /** Keeps name and detail of an open alert up to date. Returns false when there is none. */
  #refresh(key, p) {
    const place = this.#open(key);
    if (!place) return false;
    const { a, x } = place;
    // A number that moves all the time is only told again when it has become clearly larger.
    if (p.at === 0 && Number(p.detail) <= Number(x.detail) * 1.2) return true;
    const now = { name: p.camera?.name ?? p.name ?? null, detail: p.detail ?? null, ...(p.camera ? { groups: p.camera.groups } : {}) };
    if (JSON.stringify(now) !== JSON.stringify({ name: x.name, detail: x.detail, ...(p.camera ? { groups: x.groups } : {}) })) { Object.assign(x, now); this.#dirty.add(a.id); }
    return true;
  }

  #begin(key, p, since, now) {
    const fresh = { since, endedAt: null, checkedAt: null, checkedBy: null };
    const again = this.#alerts.findLast((a) => a.rule === p.rule && (a.cameras ? a.cameras.some((c) => c.id === p.camera?.id && now - c.endedAt < this.#times.againMs) : a.key === key && now - a.endedAt < this.#times.againMs));
    let a = again;
    if (again) {
      const x = again.cameras ? again.cameras.find((c) => c.id === p.camera.id) : again;
      Object.assign(x, { ...fresh, since: x.since, detail: p.detail ?? null });
      again.endedAt = null;
      again.times += 1;
    } else if (p.camera) {
      a = this.#alerts.findLast((x) => x.rule === p.rule && x.endedAt === null && now - x.startedAt < this.#times.togetherMs);
      const camera = { ...p.camera, detail: p.detail ?? null, ...fresh };
      if (a) a.cameras.push(camera);
      else { a = { id: randomUUID(), rule: p.rule, level: RULES[p.rule].level, key: null, name: null, detail: null, startedAt: now, ...fresh, times: 1, cameras: [camera] }; this.#alerts.push(a); }
    } else {
      a = { id: randomUUID(), rule: p.rule, level: RULES[p.rule].level, key, name: p.name ?? null, detail: p.detail ?? null, startedAt: now, ...fresh, times: 1, cameras: null };
      this.#alerts.push(a);
    }
    this.#dirty.add(a.id);
    this.#log.warn({ rule: p.rule, camera: p.camera?.id, detail: p.detail }, 'alert');
  }

  #end(found, old, now) {
    for (const a of this.#alerts) {
      if (a.endedAt !== null) continue;
      for (const x of a.cameras ?? [a]) {
        const key = a.cameras ? `${a.rule} ${x.id}` : a.key;
        const off = this.#rules[a.rule] === false;
        if (x.endedAt !== null || (found.has(key) && !off)) continue;
        // Without a new report nobody knows whether the problem is gone.
        if (!off && this.#sourceOf(key).some((s) => old.has(s))) { this.#gone.delete(key); continue; }
        if (!this.#gone.has(key)) this.#gone.set(key, now);
        const since = this.#gone.get(key);
        if (now - since < this.#times.goneMs && !off) continue;
        this.#gone.delete(key);
        x.endedAt = since;
        this.#dirty.add(a.id);
      }
      if (a.cameras?.every((c) => c.endedAt !== null)) a.endedAt = Math.max(...a.cameras.map((c) => c.endedAt));
    }
  }

  /** What is over, checked off and in the database need not be kept here. */
  #forget(now) {
    const done = (a) => a.endedAt !== null && now - a.endedAt > this.#times.againMs && !this.#dirty.has(a.id) && (isChecked(a) || now - a.endedAt > this.#config.alerts.keepDays * DAY);
    this.#alerts = this.#alerts.filter((a) => !done(a));
    let tooMany = this.#alerts.length - MOST;
    if (tooMany > 0) this.#alerts = this.#alerts.filter((a) => !(a.endedAt !== null && !this.#dirty.has(a.id) && (tooMany -= 1) >= 0));
  }

  async #readRules() {
    let text = '{}';
    try { text = await readFile(this.#rulesFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return; }
    if (text === this.#rulesText) return;
    this.#rulesText = text;
    let value = null;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* reported below */ }
    const { rules } = parseRules(value);
    if (rules) this.#rules = rulesWith(rules); else this.#log.error('alerts.json has a mistake, the rules before it stay in use');
  }

  // --- keeping them

  /** First the file, which never depends on anything, and then the database. */
  async #save() {
    await this.#write();
    if (!this.#dirty.size || !this.#db) return;
    try {
      for (const id of [...this.#dirty]) {
        const a = this.#alerts.find((x) => x.id === id);
        if (a) {
          const { id: _id, ...rest } = a;
          await this.#db.alerts.replaceOne({ _id }, { ...rest, done: isChecked(a), ...(a.endedAt === null ? {} : { expiresAt: new Date(a.endedAt + this.#config.alerts.keepDays * DAY) }) }, { upsert: true });
        }
        this.#dirty.delete(id);
      }
      this.#databaseLost = false;
    } catch (e) {
      if (!this.#databaseLost) this.#log.warn(e, 'the alerts are not in the database yet, trying again');
      this.#databaseLost = true;
    }
    await this.#write();
  }

  async #write() {
    const text = JSON.stringify({ alerts: this.#alerts, pauses: this.#pauses, dirty: [...this.#dirty], restarts: this.#restarts });
    if (text === this.#saved) return;
    await mkdir(path.dirname(this.#file), { recursive: true });
    await writeWhole(this.#file, text);
    this.#saved = text;
  }

  // --- for the screens

  /** What is open or not checked off, newest first, with only what this user may see. */
  current(user) { return this.#alerts.map((a) => alertFor(user, a)).filter((a) => a && (a.endedAt === null || !a.checked)).sort((a, b) => b.startedAt - a.startedAt); }
  unchecked(user) { return this.current(user).filter((a) => !a.checked).length; }

  /** Earlier and present alerts from the database, newest first. `before` is the id of the last one that was shown. */
  async history(user, { rule, camera, from, to, before }) {
    const q = [{ rule: { $in: Object.keys(RULES).filter((id) => maySeeRule(user, id) && (!rule || id === String(rule))) } }];
    if (user.groups !== null) q.push({ $or: [{ cameras: null }, { 'cameras.groups': { $in: user.groups } }] });
    if (camera) q.push({ 'cameras.id': String(camera) });
    if (from) q.push({ startedAt: { $gte: from } });
    if (to) q.push({ startedAt: { $lt: to } });
    const last = before ? await this.#db.alerts.findOne({ _id: String(before) }, { projection: { startedAt: 1 } }) : null;
    if (last) q.push({ $or: [{ startedAt: { $lt: last.startedAt } }, { startedAt: last.startedAt, _id: { $lt: last._id } }] });
    const list = await this.#db.alerts.find({ $and: q }).sort({ startedAt: -1, _id: -1 }).limit(100).toArray();
    return list.map(({ _id, ...a }) => alertFor(user, { id: _id, ...a })).filter(Boolean);
  }

  /** Checks alerts off, or takes that back. For cameras it counts only for those that this user may see. */
  check(user, ids, checked, now = Date.now()) {
    const r = this.#work.then(async () => {
      let count = 0;
      // Earlier ones are only in the database. They come back for a while, and leave again when they are saved.
      const others = ids.filter((id) => !this.#alerts.some((a) => a.id === id));
      if (others.length && this.#db) this.#alerts.unshift(...(await this.#db.alerts.find({ _id: { $in: others } }).toArray()).map(({ _id, expiresAt: _, done: __, ...a }) => { void _; void __; return { id: _id, ...a }; }));
      for (const a of this.#alerts.filter((x) => ids.includes(x.id) && alertFor(user, x))) {
        for (const x of a.cameras ? a.cameras.filter((c) => maySee(user.groups, c.groups)) : [a]) {
          if ((x.checkedAt !== null) === checked) continue;
          Object.assign(x, checked ? { checkedAt: now, checkedBy: user.username } : { checkedAt: null, checkedBy: null });
        }
        this.#dirty.add(a.id);
        count += 1;
      }
      await this.#save();
      return count;
    });
    this.#work = r.then(() => {}, () => {});
    return r;
  }

  #isPaused({ camera }) { return this.#pauses.some((p) => p.scope === 'all' || (camera && (p.scope === 'camera' ? p.target === camera.id : camera.groups.includes(p.target)))); }

  pauses(user) { const now = Date.now(); return this.#pauses.filter((p) => p.until > now && (p.scope === 'all' || (p.scope === 'camera' ? maySee(user.groups, p.groups) : user.groups === null || user.groups.includes(p.target)))).map(({ groups: _, ...p }) => { void _; return p; }); }

  /** `pause`: {scope: 'all' | 'group' | 'camera', target, name, groups}. The caller makes sure that the user may do this. */
  pause(user, pause, hours, now = Date.now()) {
    const r = this.#work.then(async () => {
      this.#pauses = [...this.#pauses.filter((p) => p.scope !== pause.scope || p.target !== pause.target), { id: randomUUID(), ...pause, by: user.username, until: now + hours * 60 * MINUTE }];
      await this.#write();
    });
    this.#work = r.catch(() => {});
    return r;
  }

  resume(user, id) {
    const r = this.#work.then(async () => {
      if (!this.pauses(user).some((p) => p.id === id)) return false;
      this.#pauses = this.#pauses.filter((p) => p.id !== id);
      await this.#write();
      return true;
    });
    this.#work = r.then(() => {}, () => {});
    return r;
  }
}

const isChecked = (a) => (a.cameras ? a.cameras.every((c) => c.checkedAt !== null) : a.checkedAt !== null);
const maySeeRule = (user, rule) => RULES[rule] !== undefined && (RULES[rule].area !== 'storage' || user.permissions.includes('storage.view'));

/** An alert as this user may see it, or null. */
export function alertFor(user, a) {
  if (!maySeeRule(user, a.rule)) return null;
  const base = { id: a.id, rule: a.rule, level: a.level, startedAt: a.startedAt, times: a.times };
  if (!a.cameras) return { ...base, name: a.name, detail: a.detail, since: a.since, endedAt: a.endedAt, checked: a.checkedAt !== null, checkedAt: a.checkedAt, checkedBy: a.checkedBy, cameras: null };
  const cameras = a.cameras.filter((c) => maySee(user.groups, c.groups));
  if (!cameras.length) return null;
  const last = cameras.filter((c) => c.checkedAt !== null).sort((x, y) => y.checkedAt - x.checkedAt)[0];
  const checked = cameras.every((c) => c.checkedAt !== null);
  return {
    ...base, name: null, detail: null, since: Math.min(...cameras.map((c) => c.since)), endedAt: cameras.some((c) => c.endedAt === null) ? null : Math.max(...cameras.map((c) => c.endedAt)),
    checked, checkedAt: checked ? last.checkedAt : null, checkedBy: checked ? last.checkedBy : null, cameras: cameras.map(({ id, name, detail, since, endedAt }) => ({ id, name, detail, since, endedAt })),
  };
}
