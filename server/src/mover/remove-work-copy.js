import { stat, unlink } from 'node:fs/promises';

/**
 * The only place in Archivon that removes a recording.
 * It removes the working copy, and only when the stored copy is there with the same size.
 */
export async function removeWorkCopy(workFile, storedFile, size) {
  const [work, stored] = await Promise.all([
    stat(workFile).catch((e) => { if (e.code === 'ENOENT') return null; throw e; }),
    stat(storedFile),
  ]);
  if (!work) return;
  if (work.size !== size || stored.size !== size || (work.ino === stored.ino && work.dev === stored.dev)) {
    throw new Error('the working copy was kept, because the stored copy is not a complete second file');
  }
  await unlink(workFile);
}
