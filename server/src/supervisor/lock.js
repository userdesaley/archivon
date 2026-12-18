import { createHash } from 'node:crypto';
import net from 'node:net';
import { SLUG } from '../shared/paths.js';

/**
 * Makes sure only one Archivon uses a data folder. Resolves to false when another copy holds it.
 * It uses a named pipe because Windows frees it even after a crash, so nothing stale can block a start.
 */
export function lockDataDir(dataDir) {
  const id = createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0, 24);
  const server = net.createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once('error', (e) => (e.code === 'EADDRINUSE' ? resolve(false) : reject(e)));
    server.listen(`\\\\.\\pipe\\${SLUG}-${id}`, () => {
      server.unref();
      resolve(true);
    });
  });
}
