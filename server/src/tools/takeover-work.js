import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { BadFile, probe } from '../indexer/probe.js';
import { parseSources } from '../recorder/sources.js';
import { isDuplicate } from '../shared/database.js';
import { israelTime } from '../shared/israel-time.js';
import { readName, timesOf } from '../shared/old-recording.js';
import { pool } from '../shared/pool.js';
import { findProgram } from '../shared/programs.js';
import { suggestSlug } from '../shared/slug.js';

const BY = { username: 'takeover command' };
const AT_ONCE = 16;
const SAMPLES = 10;                                               // files of each camera that are measured before anything is done
export const MANAGER = { id: 'camera-manager', name: 'Camera manager', permissions: ['playback.view', 'sources.view', 'sources.manage', 'sources.restart', 'health.view', 'alerts.view'], groups: null };
const ROLES = { super_admin: 'administrator', admin: 'administrator', stream_admin: MANAGER.id };

/** Something the person at the command must correct. Shown without a stack trace. */
export class TakeoverError extends Error {}

async function readJson(file, what) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (e) { throw new TakeoverError(`The file with the ${what} can not be read (${e.code}): ${file}`); }
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new TakeoverError(`The file with the ${what} is not valid JSON: ${file}`); }
}

const plain = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isMulticast = (ip) => { const n = Number(String(ip).split('.')[0]); return n >= 224 && n <= 239; };

/**
 * Takes over cameras, users and recordings of the old system. `look` changes nothing and says what would happen.
 * `apply` does exactly that, and may be repeated. Nothing of the old system is ever changed: it is only read.
 */
export class Takeover {
  #db; #accounts; #documents; #config;

  constructor({ db, accounts, documents, config }) { this.#db = db; this.#accounts = accounts; this.#documents = documents; this.#config = config; }

  // --- looking

  /** `input`: {recordings, streams, users, name, standardPasswords}. Every part may be missing. */
  async look(input, say = () => {}) {
    const plan = { name: input.name ?? 'Old recordings', cameras: null, folder: null, users: null };
    const { value: cameras, broken } = await this.#documents.read('cameras');
    if (broken) throw new TakeoverError('The camera file sources.json has a mistake. It must be corrected first.');
    const taken = new Set([...cameras.map((c) => c.slug), ...(await this.#db.sources.find().toArray()).map((s) => s.slug)]);
    plan.cameras = input.streams ? this.#lookAtCameras(await readJson(input.streams, 'cameras'), cameras, taken) : { add: [], link: [], known: [], refused: [] };
    if (input.users) plan.users = await this.#lookAtUsers(await readJson(input.users, 'users'), input.standardPasswords ?? []);
    if (input.recordings) plan.folder = await this.#lookAtFolder(path.resolve(input.recordings), cameras, plan.cameras, taken, say);
    return plan;
  }

  #lookAtCameras(list, cameras, taken) {
    if (!Array.isArray(list)) throw new TakeoverError('The file with the cameras must be a list, such as streams.json of the old system.');
    const r = { add: [], link: [], known: [], refused: [] };
    const places = new Map(cameras.filter((c) => c.address).map((c) => [`${c.address}:${c.port}`, c]));
    const seen = new Set();
    for (const s of list) {
      const old = typeof s?.id === 'string' ? s.id : '';
      const name = plain(s?.name || old).slice(0, 80);
      if (!old || seen.has(old)) { r.refused.push({ old, why: old ? 'this name is twice in the list' : 'it has no name' }); continue; }
      seen.add(old);
      const before = cameras.find((c) => c.legacyIds?.includes(old));
      if (before) { r.known.push({ old, id: before.id, name: before.name }); continue; }
      const same = places.get(`${s.ip}:${s.port}`);
      if (same) { r.link.push({ old, id: same.id, name: same.name }); continue; }
      const slug = suggestSlug(old, [...taken]);
      const camera = { id: randomUUID(), slug, name: name || slug, protocol: isMulticast(s.ip) ? 'udp-multicast' : 'udp-unicast', address: s.ip, port: s.port, enabled: false, legacyIds: [old] };
      try {
        parseSources(JSON.stringify([camera]));
      } catch (e) { r.refused.push({ old, why: `not valid: ${[...new Set((e.issues ?? []).map((i) => i.field))].join(', ') || 'entry'}` }); continue; }
      taken.add(slug);
      places.set(`${s.ip}:${s.port}`, camera);
      r.add.push({ old, camera });
    }
    return r;
  }

  async #lookAtUsers(file, standardPasswords) {
    const list = Array.isArray(file) ? file : file?.users;
    if (!Array.isArray(list)) throw new TakeoverError('The file with the users has no list of users.');
    const r = { add: [], known: [], refused: [] };
    const names = new Set((await this.#accounts.users()).map((u) => u.username));
    for (const u of list) {
      const shown = plain(u?.username).slice(0, 64) || '(no name)';
      const role = ROLES[u?.role ?? 'admin'];
      const entry = { username: u?.username, name: plain(u?.displayName || u?.username).slice(0, 80), role, hash: u?.passwordHash };
      if (!role) { r.refused.push({ username: shown, why: `unknown role "${plain(u.role).slice(0, 40)}"` }); continue; }
      const why = this.#accounts.refusesOld(entry);
      if (why) { r.refused.push({ username: shown, why }); continue; }
      if (names.has(entry.username.normalize('NFC').trim().toLowerCase())) { r.known.push({ username: shown }); continue; }
      const guesses = [...new Set([...standardPasswords.filter(Boolean), entry.username, 'admin', 'password', '12345678', '123456'])];
      let weak = false;
      for (const g of guesses) if (!weak && await this.#accounts.hashFits(g, entry.hash)) weak = true;
      if (weak) { r.refused.push({ username: shown, why: 'it still has a standard password. Add this user by hand' }); continue; }
      names.add(entry.username.toLowerCase());
      r.add.push(entry);
    }
    return r;
  }

  async #lookAtFolder(root, cameras, plan, taken, say) {
    let names;
    try { names = await readdir(root, { withFileTypes: true }); } catch (e) { throw new TakeoverError(`The folder with the recordings can not be opened (${e.code}): ${root}`); }
    const { value: folders, broken } = await this.#documents.read('locations');
    if (broken) throw new TakeoverError('The file locations.json has a mistake. It must be corrected first.');
    const before = folders.find((l) => l.root.toLowerCase() === root.toLowerCase());
    if (before && !before.readOnly) throw new TakeoverError(`This folder is already a storage folder of Archivon: ${root}`);
    const folder = { root, id: before?.id ?? randomUUID(), isNew: !before, unknown: names.filter((n) => !n.isDirectory()).length, cameras: [] };
    if (!before) {
      try { this.#documents.check('locations', [...folders, { id: folder.id, name: 'x', root, readOnly: true }]); } catch (e) { throw new TakeoverError(`This folder can not be used, because it is inside another folder of Archivon or contains one: ${root} (${e.issues?.map((i) => i.code).join(', ') ?? e.message})`); }
    }
    const known = new Map([...cameras.flatMap((c) => (c.legacyIds ?? []).map((old) => [old, { id: c.id, slug: c.slug, name: c.name }])), ...(await this.#db.sources.find({ legacyIds: { $exists: true } }).toArray()).flatMap((s) => s.legacyIds.map((old) => [old, { id: s._id, slug: s.slug, name: s.name }]))]);
    for (const x of plan.link) known.set(x.old, { id: x.id, name: x.name, slug: (cameras.find((c) => c.id === x.id) ?? plan.add.find((a) => a.camera.id === x.id).camera).slug });
    for (const x of plan.add) known.set(x.old, { id: x.camera.id, name: x.camera.name, slug: x.camera.slug });
    const ffprobe = findProgram(this.#config.recorder.ffmpegDir, 'ffprobe.exe');
    for (const d of names.filter((n) => n.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      say(`  ${d.name} …`);
      const c = { old: d.name, files: 0, isNew: 0, unknown: 0, empty: 0, byName: 0, bytes: 0, first: null, last: null, sample: { measured: 0, damaged: 0 } };
      const good = [];
      await this.#each(root, d.name, (f) => {
        if (!f.name) { c.unknown += 1; return; }
        c.files += 1; c.bytes += f.size;
        if (!f.size) c.empty += 1; else good.push(f.file);
        if (f.times.by === 'name') c.byName += 1;
        c.first = Math.min(c.first ?? Infinity, f.times.startMs); c.last = Math.max(c.last ?? -Infinity, f.times.endMs);
      });
      if (!c.files) { folder.unknown += c.unknown; continue; }
      c.isNew = c.files - await this.#db.recordings.countDocuments({ locationId: folder.id, folder: d.name });
      const some = good.filter((_, i) => i % Math.ceil(good.length / SAMPLES) === 0);
      await pool(some, 4, async (file) => {
        try { await probe(ffprobe, path.join(root, d.name, file)); } catch (e) { if (!(e instanceof BadFile)) throw e; c.sample.damaged += 1; }
        c.sample.measured += 1;
      });
      c.camera = known.get(d.name) ?? null;
      if (!c.camera) {
        // It is in no list any more. Its recordings get a name of their own, but nothing that could record.
        const slug = suggestSlug(d.name, [...taken]);
        taken.add(slug);
        c.camera = { id: randomUUID(), slug, name: plain(d.name).slice(0, 80) || slug, gone: true };
      }
      folder.cameras.push(c);
    }
    return folder;
  }

  /** Every file in one folder of the old system, with what its name and Windows say about it. */
  async #each(root, folder, take) {
    const files = await readdir(path.join(root, folder), { withFileTypes: true });
    await pool(files, AT_ONCE, async (f) => {
      const name = f.isFile() ? readName(f.name) : null;
      if (!name) { await take({ file: f.name, name: null }); return; }
      let s;
      try { s = await stat(path.join(root, folder, f.name)); } catch (e) { if (e.code === 'ENOENT') return; throw e; }   // the cleanup tool may work at the same time
      const writtenMs = Math.round(s.mtimeMs);
      await take({ file: f.name, name, size: s.size, writtenMs, times: timesOf(name.starts, writtenMs) });
    });
  }

  // --- doing it

  async apply(plan, say = () => {}) {
    const done = { cameras: 0, linked: 0, users: 0, recordings: 0 };
    const { add, link } = plan.cameras;
    const version = async (kind) => (await this.#documents.read(kind)).version;
    if (add.length || link.length) {
      await this.#documents.save('cameras', await version('cameras'), (list) => {
        const all = [...list, ...add.map((x) => structuredClone(x.camera))];
        for (const { old, id } of link) { const c = all.find((x) => x.id === id); if (c) c.legacyIds = [...(c.legacyIds ?? []), old]; }
        return all;
      }, BY);
      done.cameras = add.length; done.linked = link.length;
      await this.#db.takeovers.insertOne({ at: new Date(), kind: 'cameras', added: add.map((x) => x.camera.id), linked: link.map(({ id, old }) => ({ id, old })) });
    }
    if (plan.users) {
      if (plan.users.add.some((u) => u.role === MANAGER.id)) await this.#accounts.ensureRole(MANAGER, BY);
      for (const u of plan.users.add) { await this.#accounts.takeOver(u, BY); done.users += 1; }
    }
    if (plan.folder) {
      const { id, root, isNew, cameras } = plan.folder;
      if (isNew) await this.#documents.save('locations', await version('locations'), (list) => [...list, { id, name: plan.name, root, readOnly: true }], BY);
      for (const c of cameras) {
        say(`  ${c.old} …`);
        const { camera } = c;
        // The indexer does this for cameras in the list as well. Here it must be there before the first recording.
        await this.#db.sources.updateOne({ _id: camera.id }, { $setOnInsert: { slug: camera.slug, name: camera.name, groups: [], ...(camera.gone ? { legacyIds: [c.old], takeover: true } : {}) } }, { upsert: true });
        let batch = [];
        const flush = async () => { const some = batch; batch = []; if (some.length) done.recordings += await this.#insert(some); };
        await this.#each(root, c.old, async (f) => {
          if (!f.name) return;
          const { startMs, endMs, by } = f.times;
          batch.push({
            origin: `old/${id}/${c.old}/${f.file}`, sourceId: camera.id, slug: camera.slug, state: 'stored', container: 'mp4', unchecked: true,
            locationId: id, folder: c.old, relPath: `${c.old}/${f.file}`, size: f.size, startUtc: new Date(startMs), endUtc: new Date(endMs), durationMs: endMs - startMs,
            localDate: israelTime(startMs).date, hasAudio: false, enteredAt: new Date(), legacy: { writtenMs: f.writtenMs, timeBy: by },
          });
          if (batch.length >= 1000) await flush();
        });
        await flush();
      }
    }
    return done;
  }

  /** Enters what is not there yet, and returns how many that were. */
  async #insert(list) {
    try {
      return (await this.#db.recordings.insertMany(list, { ordered: false })).insertedCount;
    } catch (e) {
      if (!isDuplicate(e) || [e.writeErrors].flat().some((w) => w && w.code !== 11000)) throw e;
      return e.insertedCount ?? e.result?.insertedCount ?? 0;
    }
  }

  // --- taking it back

  /** Removes what came in by `apply`. What somebody has used since then stays, and is named. */
  async undo() {
    const r = { recordings: 0, cameras: 0, users: 0, kept: [] };
    const { value: folders, version } = await this.#documents.read('locations');
    const old = folders.filter((l) => l.readOnly).map((l) => l.id);
    if (old.length) await this.#documents.save('locations', version, (list) => list.filter((l) => !l.readOnly), BY);
    // Also entries of a folder that somebody has taken out of the list on the screen.
    r.recordings = (await this.#db.recordings.deleteMany({ container: 'mp4', 'legacy.writtenMs': { $exists: true } })).deletedCount;
    await this.#db.locations.deleteMany({ _id: { $in: old } });

    const runs = await this.#db.takeovers.find({ kind: 'cameras' }).toArray();
    const added = runs.flatMap((x) => x.added);
    const linked = runs.flatMap((x) => x.linked);
    const cameras = await this.#documents.read('cameras');
    const remove = [];
    for (const c of cameras.value.filter((x) => added.includes(x.id))) {
      if (c.enabled || await this.#db.recordings.findOne({ sourceId: c.id })) r.kept.push(`camera ${c.slug}: it is switched on or has new recordings`);
      else remove.push(c.id);
    }
    if (remove.length || linked.length || added.length) {
      await this.#documents.save('cameras', cameras.version, (list) => list.filter((c) => !remove.includes(c.id)).map((c) => {
        const names = (c.legacyIds ?? []).filter((x) => !added.includes(c.id) && !linked.some((l) => l.id === c.id && l.old === x));
        return { ...c, legacyIds: names.length ? names : undefined };
      }), BY);
    }
    r.cameras = remove.length;
    await this.#db.sources.deleteMany({ $or: [{ takeover: true }, { _id: { $in: remove } }] });
    const users = await this.#accounts.undoTakeOver(BY);
    r.users = users.removed;
    r.kept.push(...users.kept.map((u) => `user ${u}: the new password was already chosen`));
    if (!users.kept.length) await this.#accounts.removeRole(MANAGER.id, BY).catch(() => {});
    await this.#db.takeovers.deleteMany({});
    return r;
  }
}

// --- the report

const day = (ms) => (ms === null ? '-' : israelTime(ms).date);
const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;

/** What `look` found, for a person. There is no password and no password code in it. */
export function reportOf(plan) {
  const lines = [];
  const part = (title, list, show) => { if (list.length) lines.push('', `${title}: ${list.length}`, ...list.map((x) => `  ${show(x)}`)); };
  const { add, link, known, refused } = plan.cameras;
  lines.push('CAMERAS');
  part('Are added, switched off', add, (x) => `${x.old}  ->  ${x.camera.name} (${x.camera.address}:${x.camera.port}, folder ${x.camera.slug})`);
  part('Are linked to a camera that Archivon has already', link, (x) => `${x.old}  ->  ${x.name}`);
  part('Were taken over before', known, (x) => `${x.old}  ->  ${x.name}`);
  part('NOT taken over', refused, (x) => `${x.old || '(no name)'}: ${x.why}`);
  if (plan.users) {
    lines.push('', 'USERS');
    part('Are added, and must choose a new password', plan.users.add, (u) => `${u.username}  ->  ${u.role}`);
    part('Exist in Archivon already and stay as they are', plan.users.known, (u) => u.username);
    part('NOT taken over', plan.users.refused, (u) => `${u.username}: ${u.why}`);
  }
  if (plan.folder) {
    const { root, isNew, cameras, unknown } = plan.folder;
    const sum = (k) => cameras.reduce((a, c) => a + c[k], 0);
    lines.push('', 'RECORDINGS', '', `Folder: ${root}${isNew ? '' : ' (known already)'}`, `Files: ${sum('files')}, ${gb(sum('bytes'))}. New for Archivon: ${sum('isNew')}`);
    if (unknown + sum('unknown')) lines.push(`Other files, which are left alone: ${unknown + sum('unknown')}`);
    for (const c of cameras) {
      lines.push('', `  ${c.old}  ->  ${c.camera.name}${c.camera.gone ? ' (no longer in the list of cameras, only its recordings)' : ''}`, `    ${c.files} files, ${gb(c.bytes)}, from ${day(c.first)} to ${day(c.last)}`);
      if (c.isNew !== c.files) lines.push(`    entered already: ${c.files - c.isNew}`);
      if (c.empty) lines.push(`    empty files: ${c.empty}`);
      if (c.byName) lines.push(`    time taken from the name, because the file was changed later: ${c.byName}`);
      if (c.sample.damaged) lines.push(`    damaged: ${c.sample.damaged} of ${c.sample.measured} that were measured as a sample`);
    }
  }
  return `${lines.join('\n')}\n`;
}
