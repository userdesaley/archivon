import { lstat, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DAY_FOLDER, readOwnName } from '../shared/own-recording.js';

/**
 * The only place in Archivon that deletes a stored recording. It is called for one entry of the database that was marked
 * for it before, and only after the mark of the folder was found to be right.
 *
 * Returns 'deleted', 'gone' when the file was not there any more, or 'changed' when it is not the file that was
 * recorded. Then it stays.
 */
export async function deleteRecording(place, { relPath, slug, size, state }) {
  const [camera, day, name, ...more] = relPath.split('/');
  // Exactly the names that Archivon gives. Nothing else can be reached from here, whatever the database says.
  if (place.readOnly || state !== 'deleting' || more.length || camera !== slug || !DAY_FOLDER.test(day) || readOwnName(name)?.camera !== camera) return 'changed';
  const file = place.path(relPath);
  let facts;
  try { facts = await lstat(file); } catch (e) { if (e.code === 'ENOENT') return 'gone'; throw e; }
  if (!facts.isFile() || facts.size !== size) return 'changed';
  try { await unlink(file); } catch (e) { if (e.code === 'ENOENT') return 'gone'; throw e; }
  return 'deleted';
}

/** Removes the folder of a day when nothing is in it. Windows refuses it for any other folder. */
export async function removeEmptyDay(place, folder) {
  const [camera, day, ...more] = folder.split('/');
  if (place.readOnly || more.length || !camera || !DAY_FOLDER.test(day ?? '')) return;
  await rmdir(path.join(place.path(folder))).catch(() => {});
}
