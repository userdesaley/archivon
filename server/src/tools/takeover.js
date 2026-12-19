// Takes over cameras, users and recordings of the old system: see HELP.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { AccountError, Accounts } from '../shared/accounts.js';
import { ConfigError, loadConfig } from '../shared/config.js';
import { Database, isDatabaseError } from '../shared/database.js';
import { Documents, SaveError } from '../web/documents.js';
import { reportOf, Takeover, TakeoverError } from './takeover-work.js';

const HELP = `Takes over cameras, users and recordings of the old system. The old system is only read, never changed.

  --recordings <folder>   the old archive, with one folder for each camera
  --streams <file>        the old list of cameras, streams.json
  --users <file>          the old list of users, users.json
  --name <text>           how the old recordings are called on the storage screen
  --apply                 do it. Without this, it only looks and writes a report
  --undo                  remove again what was taken over. No file is touched`;

let hidden = false;
let keyboard = null;
const typed = [];
const waiting = [];
/** Asks one question. `secret`: what is typed is not shown. */
function ask(question, secret = false) {
  if (!keyboard) {
    const screen = new Writable({ write(chunk, _, done) { if (!hidden) process.stdout.write(chunk); done(); } });
    keyboard = createInterface({ input: process.stdin, output: screen, terminal: process.stdin.isTTY ?? false, historySize: 0 });
    keyboard.on('line', (line) => { const next = waiting.shift(); if (next) next(line); else typed.push(line); });
    keyboard.on('close', () => { for (const next of waiting.splice(0)) next(''); typed.push('', '', ''); });
    keyboard.on('SIGINT', () => keyboard.close());
  }
  process.stdout.write(question);
  hidden = secret;
  return new Promise((resolve) => {
    const answer = (line) => { hidden = false; if (secret) process.stdout.write('\n'); resolve(line); };
    if (typed.length) answer(typed.shift()); else waiting.push(answer);
  });
}
const confirm = async (word) => (await ask(`Type "${word}" and Enter to go on: `)).trim() === word;

async function run() {
  const { values: o } = parseArgs({ options: { recordings: { type: 'string' }, streams: { type: 'string' }, users: { type: 'string' }, name: { type: 'string' }, apply: { type: 'boolean' }, undo: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (o.help || !(o.recordings || o.streams || o.users || o.undo)) { console.log(HELP); return; }
  const config = loadConfig(process.env.ARCHIVON_CONFIG ?? '');
  if (!config.database.uri) throw new ConfigError('No database is set in the settings file.');
  const db = new Database(config.database.uri);
  try {
    await db.ready();
    const work = new Takeover({ db, accounts: new Accounts(db), documents: new Documents({ db, config }), config });
    if (o.undo) {
      console.log('This removes the recordings, cameras and users that were taken over. No file is touched.');
      if (!await confirm('undo')) { console.log('Nothing was changed.'); return; }
      const r = await work.undo();
      console.log(`Removed: ${r.recordings} recordings, ${r.cameras} cameras, ${r.users} users.`);
      for (const k of r.kept) console.log(`Stays: ${k}`);
      return;
    }
    const standardPasswords = [];
    if (o.users) standardPasswords.push(await ask('The standard password of the old system, so that nobody keeps it (not shown, Enter if there was none): ', true));
    console.log('Looking. Nothing is changed yet.');
    const plan = await work.look({ ...o, standardPasswords }, (line) => console.log(line));
    const report = reportOf(plan);
    const file = path.join(config.dataDir, 'reports', `takeover-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}.txt`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, report);
    console.log(`\n${report}\nThe same is in ${file}`);
    if (!o.apply) { console.log('\nNothing was changed. Add --apply to do it.'); return; }
    console.log('');
    if (!await confirm('takeover')) { console.log('Nothing was changed.'); return; }
    const r = await work.apply(plan, (line) => console.log(line));
    console.log(`Done: ${r.recordings} recordings, ${r.cameras} cameras added, ${r.linked} linked, ${r.users} users.`);
    if (o.recordings) console.log('Archivon now checks the files one by one. The storage screen shows how far it is.');
  } finally {
    await db.close();
  }
}

let code = 0;
try {
  await run();
} catch (e) {
  code = 1;
  if (e instanceof TakeoverError || e instanceof ConfigError || e.code?.startsWith?.('ERR_PARSE_ARGS')) console.error(e.message);
  else if (e instanceof SaveError) console.error(e.code === 'changed-meanwhile' ? 'Somebody changed the cameras or folders at the same moment. Please run it again.' : `It could not be saved: ${e.code} ${JSON.stringify(e.issues ?? '')}`);
  else if (e instanceof AccountError) console.error(`A user could not be taken over: ${e.code}`);
  else if (isDatabaseError(e)) console.error('The database can not be reached. Archivon must be running. Run it again later: it goes on where it stopped.');
  else throw e;
}
process.exit(code);
