import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig } from '../shared/config.js';
import { openLog } from '../shared/logger.js';
import { VERSION } from '../shared/paths.js';
import { OwnDatabase } from '../shared/own-database.js';
import { BackupClock } from './backup-clock.js';
import { writeWhole } from '../shared/write-whole.js';
import { lockDataDir } from './lock.js';
import { Supervisor } from './supervisor.js';

const EXIT = { config: 2, alreadyRunning: 3 };
const entry = (part) => path.join(import.meta.dirname, '..', part, 'main.js');

const MORE_THREADS = { UV_THREADPOOL_SIZE: '16' };
const WORKERS = [
  { name: 'recorder', entry: entry('recorder'), stopMs: 20_000 },
  { name: 'indexer', entry: entry('indexer'), stopMs: 20_000 },
  // A dead server holds up each file operation for about 21 seconds. With more threads the rest goes on.
  { name: 'mover', entry: entry('mover'), stopMs: 20_000, env: MORE_THREADS },
  { name: 'web', entry: entry('web'), stopMs: 5_000, wantsStatus: true, env: MORE_THREADS },
];
// The recorder finishes its open files, the indexer enters them, and the mover ends the copies it began.
const STOP_ORDER = ['web', 'recorder', 'indexer', 'mover'];

function readConfig() {
  try {
    const { values } = parseArgs({ options: { config: { type: 'string' } } });
    const file = values.config ?? process.env.ARCHIVON_CONFIG;
    if (!file) throw new ConfigError('Give the settings file: --config <file>');
    return { config: loadConfig(file), file: path.resolve(file) };
  } catch (e) {
    if (!(e instanceof ConfigError) && !e.code?.startsWith('ERR_PARSE_ARGS')) throw e;
    console.error(e.message);
    return process.exit(EXIT.config);
  }
}

const { config, file } = readConfig();
if (!(await lockDataDir(config.dataDir))) {
  console.error(`Archivon is already running with the data folder ${config.dataDir}`);
  process.exit(EXIT.alreadyRunning);
}

mkdirSync(path.join(config.dataDir, 'state'), { recursive: true });
const { log, close } = await openLog(config, 'supervisor');
log.info({ version: VERSION, node: process.version, dataDir: config.dataDir }, 'starting');

// Recording must not wait for the database, so all parts start at the same time.
let databaseReady = !config.database.own;
const database = config.database.own ? new OwnDatabase({ config, log }) : null;
if (database) {
  config.database.uri = database.uri;
  database.start().then(() => { databaseReady = true; note(); }).catch((e) => log.error(e, 'the database can not be used'));
}
const backup = new BackupClock({ config, file, log });
backup.start();

const supervisor = new Supervisor({ config, log, workers: WORKERS, stopOrder: STOP_ORDER });

const shown = Object.fromEntries(supervisor.status().map((w) => [w.name, w.state]));
/** For the installer: it must know whether a new version runs well, also when the web server does not. */
let noting = Promise.resolve();
function note() {
  const text = JSON.stringify({ version: VERSION, at: Date.now(), database: databaseReady, parts: supervisor.status().map(({ name, state, restarts }) => ({ name, state, restarts })) });
  noting = noting.then(() => writeWhole(path.join(config.dataDir, 'state', 'running.json'), text)).catch((e) => log.warn(e, 'the state could not be noted'));
}
setInterval(note, 20_000).unref();
supervisor.on('change', note);
supervisor.on('change', (status) => {
  for (const w of status) {
    if (shown[w.name] === w.state) continue;
    shown[w.name] = w.state;
    const wait = w.nextTryAt ? `, next try in ${Math.round((w.nextTryAt - Date.now()) / 1000)} s` : '';
    console.log(`${w.name}: ${w.state}${wait}`);
  }
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'stopping');
  await backup.stop();
  await supervisor.stop();
  await database?.stop();                                        // the last one: until now the others entered what they had
  log.info('stopped');
  close();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGBREAK', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(signal));

function crash(e) {
  log.fatal(e, 'unexpected error');
  console.error(e);
  close();
  process.exit(1);                                               // the workers notice and stop by themselves
}
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);

const { host, port, basePath } = config.web;
console.log(`Archivon ${VERSION}: http://${host.includes(':') ? `[${host}]` : host}:${port}${basePath}`);
supervisor.start();
