import { randomUUID } from 'node:crypto';
import { open, readdir, readFile, statfs, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MARKER } from './place.js';

/**
 * Tries a storage folder as the mover would use it: one tiny file is written, read and removed again.
 * The file has a new random name and is only made if there is none with it, so nothing else can be touched.
 * Returns {exists, readable, writable, total, free, marker: null | 'own' | 'foreign'}.
 */
export async function tryFolder(root, { id, installation, readOnly = false }) {
  const result = { exists: false, readable: false, writable: false, total: null, free: null, marker: null };
  try {
    await readdir(root);
    result.exists = true;
    result.readable = true;
  } catch (e) {
    result.exists = e.code === 'EPERM' || e.code === 'EACCES';
    // A folder that is not there yet is made when it is first used. The disk or share above it must be there.
    if (!result.exists) { try { await readdir(path.parse(root).root); result.canBeMade = true; } catch { result.canBeMade = false; } }
    return result;
  }
  try {
    const s = await statfs(root);
    result.total = s.blocks * s.bsize;
    result.free = s.bavail * s.bsize;
  } catch { /* some servers don't say */ }
  if (readOnly) return result;                                   // nothing is ever written there, not even for a moment
  try {
    const mark = JSON.parse(await readFile(path.join(root, MARKER), 'utf8'));
    result.marker = mark?.installation === installation && mark?.location === id ? 'own' : 'foreign';
  } catch (e) {
    if (e.code !== 'ENOENT') result.marker = 'foreign';
  }
  const file = path.join(root, `.archivon-test-${randomUUID()}`);
  let handle;
  try {
    handle = await open(file, 'wx');
  } catch {
    return result;
  }
  try {
    await handle.writeFile('test');
    await handle.close();
    result.writable = await readFile(file, 'utf8') === 'test';
  } catch { /* writable stays false */ } finally {
    await handle.close().catch(() => {});
    try { await unlink(file); } catch { result.writable = false; result.leftOver = path.basename(file); }
  }
  return result;
}
