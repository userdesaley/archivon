import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { BSON, MongoClient } from 'mongodb';
import { VERSION } from '../shared/paths.js';
import { writeWhole } from '../shared/write-whole.js';

const NAME = /^archivon-backup-\d{8}T\d{6}$/;
const PART = /^archivon-backup-\d{8}T\d{6}\.part$/;
const FILES = ['app.json', 'settings.json', 'sources.json', 'locations.json', 'alerts.json', 'deletion.json', 'secrets.json', 'folder-secrets.json', 'state/secrets.key', 'state/installation.json', 'state/alerts.json'];
const FOLDERS = ['branding', 'certificate'];
const SKIP = new Set(['sessions', 'throttle']);                   // nobody stays signed in over a restore
const DAY = 86_400_000;
const NEW = '__restoring';

/** Something a person must correct. Shown without a stack trace. */
export class BackupError extends Error {}

const exists = async (file) => { try { await stat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const hashFile = async (file) => { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); };
const flush = async (file) => { const h = await open(file, 'r+'); try { await h.sync(); } finally { await h.close(); } };

async function installationOf(dataDir) {
  try { return JSON.parse(await readFile(path.join(dataDir, 'state', 'installation.json'), 'utf8')).id; } catch { return null; }
}

/** Every file that belongs into a backup, as a path inside the data folder. The certificate may have names of its own. */
async function filesOf(config) {
  const list = [...FILES];
  for (const f of FOLDERS) for (const n of await readdir(path.join(config.dataDir, f)).catch(() => [])) list.push(`${f}/${n}`);
  const c = config.web.network?.certificate;
  for (const f of [c?.cert, c?.key, c?.pfx]) if (f && !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..')) list.push(f.replaceAll('\\', '/'));
  const there = [];
  for (const f of new Set(list)) if (await exists(path.join(config.dataDir, ...f.split('/')))) there.push(f);
  return there;
}

/**
 * Makes a backup in `config.backup.dir`: database, settings and passwords, but no recordings. It may run while Archivon
 * works. A folder with the final name is always complete; until then it ends with ".part".
 * Then the oldest ones go, but only complete ones of this installation, and never the last.
 */
export async function makeBackup(config, { now = new Date() } = {}) {
  const { dir, keep } = config.backup;
  if (!dir) throw new BackupError('No folder for backups is set: backup.dir in app.json.');
  const base = path.resolve(config.dataDir, dir);
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '');
  const target = path.join(base, `archivon-backup-${stamp}`);
  const part = `${target}.part`;
  const begin = Date.now();
  await mkdir(path.join(part, 'database'), { recursive: true });
  const manifest = { format: 1, archivon: VERSION, at: now.toISOString(), installation: await installationOf(config.dataDir), collections: {}, files: {} };
  for (const f of await filesOf(config)) {
    const to = path.join(part, 'files', ...f.split('/'));
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(path.join(config.dataDir, ...f.split('/')), to);
    await flush(to);
    manifest.files[f] = await hashFile(to);
  }
  const client = new MongoClient(config.database.uri, { serverSelectionTimeoutMS: 10_000 });
  let bytes = 0;
  try {
    const db = client.db();
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
      if (SKIP.has(name) || name.endsWith(NEW) || name.startsWith('system.')) continue;
      const file = path.join(part, 'database', `${name}.bson.gz`);
      let count = 0;
      const counted = new Transform({ writableObjectMode: true, transform(doc, _, done) { count += 1; done(null, doc); } });
      // Documents as the database keeps them. Each one begins with its own length.
      await pipeline(db.collection(name).find({}, { raw: true, batchSize: 1000 }).stream(), counted, createGzip({ level: 4 }), createWriteStream(file));
      await flush(file);
      bytes += (await stat(file)).size;
      manifest.collections[name] = { count, sha256: await hashFile(file) };
    }
  } finally {
    await client.close();
  }
  await writeWhole(path.join(part, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await checkBackup(part);                                        // read again from the disk before it counts
  await rename(part, target);
  await removeOld(base, keep, manifest.installation, now);
  return { folder: target, bytes, ms: Date.now() - begin, recordings: manifest.collections.recordings?.count ?? 0 };
}

/** The only place that deletes backups. Everything that is not clearly an old backup of this installation stays. */
async function removeOld(base, keep, installation, now) {
  const mine = [];
  for (const name of (await readdir(base)).sort()) {
    const folder = path.join(base, name);
    if (PART.test(name) && now.getTime() - (await stat(folder)).mtimeMs > DAY) { await rm(folder, { recursive: true, force: true }); continue; }   // broken off long ago
    if (!NAME.test(name)) continue;
    try { if (JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8')).installation === installation) mine.push(folder); } catch { /* not ours to judge */ }
  }
  for (const folder of mine.slice(0, -keep)) await rm(folder, { recursive: true, force: true });
}

/** Reads a backup completely and compares it with its list. Returns the list. */
export async function checkBackup(folder) {
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8')); } catch { throw new BackupError(`This is not a complete backup: ${folder}`); }
  if (manifest.format !== 1) throw new BackupError('This backup was made by a newer version of Archivon.');
  for (const [f, sha] of Object.entries(manifest.files)) {
    if (f.split('/').includes('..') || path.isAbsolute(f)) throw new BackupError('This backup was changed.');
    if (await hashFile(path.join(folder, 'files', ...f.split('/'))).catch(() => null) !== sha) throw new BackupError(`The backup is damaged: ${f}`);
  }
  for (const [name, { sha256 }] of Object.entries(manifest.collections)) {
    if (!/^[\w-]+$/.test(name)) throw new BackupError('This backup was changed.');
    if (await hashFile(path.join(folder, 'database', `${name}.bson.gz`)).catch(() => null) !== sha256) throw new BackupError(`The backup is damaged: database/${name}`);
  }
  return manifest;
}

/** The documents of one file, in groups. */
async function* documentsIn(file) {
  let rest = Buffer.alloc(0);
  let group = [];
  for await (const chunk of createReadStream(file).pipe(createGunzip())) {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let at = 0;
    while (rest.length - at >= 4 && rest.length - at >= rest.readInt32LE(at)) {
      const size = rest.readInt32LE(at);
      group.push(BSON.deserialize(rest.subarray(at, at + size)));
      at += size;
      if (group.length === 1000) { yield group; group = []; }
    }
    rest = rest.subarray(at);
  }
  if (rest.length) throw new BackupError('The backup is damaged: a file ends in the middle');
  if (group.length) yield group;
}

/**
 * Brings a backup back. Archivon must be stopped, and its database running. Everything is loaded beside the present data
 * first, and takes its place only at the end. The present files are kept in a folder of their own.
 * app.json stays as it is, because paths and addresses belong to this computer.
 */
export async function restoreBackup(config, folder, { now = new Date(), say = () => {} } = {}) {
  const manifest = await checkBackup(folder);
  const client = new MongoClient(config.database.uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    const db = client.db();
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) if (name.endsWith(NEW)) await db.collection(name).drop();
    for (const [name, { count }] of Object.entries(manifest.collections)) {
      say(`  ${name}: ${count}`);
      const fresh = await db.createCollection(name + NEW);
      for await (const group of documentsIn(path.join(folder, 'database', `${name}.bson.gz`))) await fresh.insertMany(group, { ordered: false });
      const got = await fresh.countDocuments();
      if (got !== count) throw new BackupError(`Only ${got} of ${count} entries of "${name}" could be loaded. Nothing was changed.`);
    }
    const aside = path.join(config.dataDir, `before-restore-${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}`);
    const files = Object.keys(manifest.files).filter((f) => f !== 'app.json');
    for (const f of new Set([...await filesOf(config), ...files])) {
      if (f === 'app.json' || !await exists(path.join(config.dataDir, ...f.split('/')))) continue;
      const to = path.join(aside, ...f.split('/'));
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(path.join(config.dataDir, ...f.split('/')), to);
    }
    for (const f of files) {
      const to = path.join(config.dataDir, ...f.split('/'));
      await mkdir(path.dirname(to), { recursive: true });
      await writeWhole(to, await readFile(path.join(folder, 'files', ...f.split('/'))));
    }
    // The lists in use are made again from the ones that were brought back.
    for (const n of ['sources', 'locations']) if (files.includes(`${n}.json`)) await copyFile(path.join(config.dataDir, `${n}.json`), path.join(config.dataDir, 'state', `${n}.last-good.json`));
    for (const name of Object.keys(manifest.collections)) await db.renameCollection(name + NEW, name, { dropTarget: true });
    for (const name of SKIP) await db.collection(name).drop().catch(() => {});
    return { at: manifest.at, aside: await exists(aside) ? aside : null, recordings: manifest.collections.recordings?.count ?? 0 };
  } finally {
    await client.close();
  }
}
