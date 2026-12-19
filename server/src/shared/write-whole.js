import { open, rename } from 'node:fs/promises';

/** Writes a small file (text or bytes) completely or not at all, also when the program is killed or the power fails. */
export async function writeWhole(file, text) {
  const handle = await open(`${file}.new`, 'w');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(`${file}.new`, file);
}
