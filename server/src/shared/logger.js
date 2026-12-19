import { once } from 'node:events';
import path from 'node:path';
import pino from 'pino';
import roll from 'pino-roll';
import { mask } from './mask.js';
import { SLUG } from './paths.js';

const open = new Set();
/** Changes how much is written, for every log this program has open. */
export function setLogLevel(level) { for (const log of open) log.level = level; }

/**
 * Opens the log of one part: <dataDir>/logs/archivon-<part>.<n>.log
 * The oldest files of the same part are removed. Nothing else in the folder is touched.
 */
export async function openLog(config, part) {
  const { level, maxFileMb, keepFiles } = config.logs;
  const stream = await roll({
    file: path.join(config.dataDir, 'logs', `${SLUG}-${part}`),
    extension: '.log',
    size: `${Math.max(1, Math.round(maxFileMb * 1024))}k`,
    limit: { count: keepFiles, removeOtherLogFiles: true },
    mkdir: true,
  });
  // A full disk must not stop recording, so a failed log write is reported once and then ignored.
  let reported = false;
  stream.on('error', (e) => {
    if (!reported) console.error(`${SLUG} ${part}: cannot write the log (${e.code ?? e.message})`);
    reported = true;
  });
  // Until the file is open, a crash would lose everything written so far.
  if (stream.fd < 0) await once(stream, 'ready').catch(() => {});

  const log = pino({
    level,
    base: { part, pid: process.pid },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    serializers: { err: (e) => e },                              // already turned into plain data below
    hooks: {
      logMethod(args, method) {
        const a = args[0] instanceof Error ? [{ err: args[0] }, args[1] ?? args[0].message, ...args.slice(2)] : args;
        method.apply(this, a.map((v) => mask(v)));
      },
    },
  }, stream);
  open.add(log);

  const close = () => {
    open.delete(log);
    try { stream.flushSync(); } catch { /* the disk may be full or the file already closed */ }
  };
  return { log, close };
}
