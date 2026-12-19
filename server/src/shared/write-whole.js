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
  // Windows refuses to replace a file while another program, such as a virus scanner, has it open. It tries for about 8 s.
  for (let tries = 1; ; tries += 1) {
    try {
      await rename(`${file}.new`, file);
      return;
    } catch (e) {
      if (tries === 60 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise((resolve) => { setTimeout(resolve, Math.min(tries * 10, 150) * (0.5 + Math.random())); });
    }
  }
}
