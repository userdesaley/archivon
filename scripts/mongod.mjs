// A small MongoDB for development and tests. It accepts connections from this computer only.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export function findMongod() {
  const own = process.env.ARCHIVON_MONGOD;
  if (own) return existsSync(own) ? own : null;
  const base = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'MongoDB', 'Server');
  if (!existsSync(base)) return null;
  return readdirSync(base).sort((a, b) => parseFloat(a) - parseFloat(b)).map((v) => path.join(base, v, 'bin', 'mongod.exe')).filter((f) => existsSync(f)).at(-1) ?? null;
}

export const mongodArgs = (data, port, log) => ['--dbpath', data, '--port', String(port), '--bind_ip', '127.0.0.1',
  '--wiredTigerCacheSizeGB', '0.25', '--setParameter', 'diagnosticDataCollectionEnabled=false', '--logpath', log];
