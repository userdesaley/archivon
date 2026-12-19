import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';
import { writeWhole } from '../shared/write-whole.js';

/** Writes the certificate authorities that this computer trusts into a file for FFmpeg, which has none of its own. */
export async function writeAuthorities(dataDir) {
  // Windows also knows the authority of an organisation. Older versions of Node.js can't ask it.
  const list = new Set([...tls.rootCertificates, ...(tls.getCACertificates?.('system') ?? [])]);
  const file = path.join(dataDir, 'state', 'authorities.pem');
  await mkdir(path.dirname(file), { recursive: true });
  await writeWhole(file, `${[...list].join('\n')}\n`);
  return file;
}
