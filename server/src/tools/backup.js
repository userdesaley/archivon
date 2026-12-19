// Makes a backup now, or brings one back: see HELP. The supervisor runs it every night without any option.
import { mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig } from '../shared/config.js';
import { openLog } from '../shared/logger.js';
import { OwnDatabase } from '../shared/own-database.js';
import { writeWhole } from '../shared/write-whole.js';
import { lockDataDir } from '../supervisor/lock.js';
import { BackupError, checkBackup, makeBackup, restoreBackup } from './backup-work.js';

const HELP = `Without an option it makes a backup in the folder that is set as backup.dir in app.json.

  --check <folder>     read a backup completely, and say whether it is whole
  --restore <folder>   bring it back. Archivon must be stopped. Recordings are not in a backup and are not touched
  --yes                don't ask before restoring`;

async function make(config) {
  const file = path.join(config.dataDir, 'state', 'backup.json');
  const before = await readFile(file, 'utf8').then(JSON.parse).catch(() => ({}));
  await mkdir(path.dirname(file), { recursive: true });
  try {
    const r = await makeBackup(config);
    await writeWhole(file, JSON.stringify({ lastAt: Date.now(), problem: null, ...r }));
    return r;
  } catch (e) {
    await writeWhole(file, JSON.stringify({ ...before, problem: e instanceof BackupError ? e.message : e.code ?? e.message, problemAt: Date.now() })).catch(() => {});
    throw e;
  }
}

async function restore(config, folder, yes) {
  const manifest = await checkBackup(folder);
  console.log(`Backup of ${manifest.at}: ${manifest.collections.recordings?.count ?? 0} entries of recordings, ${manifest.collections.users?.count ?? 0} users.`);
  if (!await lockDataDir(config.dataDir)) throw new BackupError('Archivon is running. Stop it first.');
  if (!yes) {
    const keyboard = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await keyboard.question('Everything that was changed since then is replaced. Type "restore" and Enter to go on: ');
    keyboard.close();
    if (answer.trim() !== 'restore') { console.log('Nothing was changed.'); return; }
  }
  const quiet = { info() {}, warn() {}, error: (a, b) => console.error(b ?? a) };
  const own = config.database.own ? new OwnDatabase({ config, log: quiet }) : null;
  if (own) { config.database.uri = own.uri; await own.start(); }
  try {
    const r = await restoreBackup(config, folder, { say: (line) => console.log(line) });
    console.log(`Done. ${r.aside ? `The files from before are in ${r.aside}` : ''}`);
    console.log('app.json was not changed. The one from the backup is in its folder "files".');
  } finally {
    await own?.stop();
  }
}

let code = 0;
try {
  const { values: o } = parseArgs({ options: { config: { type: 'string' }, check: { type: 'string' }, restore: { type: 'string' }, yes: { type: 'boolean' }, nightly: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (o.help) console.log(HELP);
  else if (o.check) { const m = await checkBackup(path.resolve(o.check)); console.log(`The backup of ${m.at} is whole.`); } else {
    const config = loadConfig(o.config ?? process.env.ARCHIVON_CONFIG ?? '');
    if (o.restore) await restore(config, path.resolve(o.restore), o.yes);
    else {
      if (o.nightly) os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
      const { log, close } = await openLog(config, 'backup');
      try {
        const r = await make(config);
        log.info(r, 'backup made');
        console.log(`Backup made: ${r.folder} (${(r.bytes / 1e6).toFixed(1)} MB)`);
      } catch (e) { log.error(e, 'the backup failed'); throw e; } finally { close(); }
    }
  }
} catch (e) {
  code = 1;
  if (e instanceof BackupError || e instanceof ConfigError || e.code?.startsWith?.('ERR_PARSE_ARGS')) console.error(e.message);
  else console.error(`It failed: ${e.message}`);
}
process.exit(code);
