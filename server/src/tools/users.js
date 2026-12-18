// Manages users from the command line, until the screens for it exist.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { AccountError, Accounts } from '../shared/accounts.js';
import { ConfigError, loadConfig } from '../shared/config.js';
import { Database, isDatabaseError } from '../shared/database.js';

const HELP = `Commands:
  add [name] [role]        add a user. Roles: administrator, superuser, user
  list                     show all users and roles
  password <name>          set a new password
  role <name> <role>       give a user another role
  disable <name>           the user can't sign in any more
  enable <name>
  groups <role> <a,b|all>  let a role see only cameras of these groups, or all
  audit [count]            show the latest entries of the audit log`;
const SAY = {
  'password-short': 'The password needs at least 10 characters.', 'password-long': 'The password is too long (72 bytes at most).',
  'bad-username': 'The user name may have letters, digits and . _ @ - inside, up to 64 characters.', 'username-taken': 'This user name exists already.',
  'no-such-user': 'There is no such user.', 'no-such-role': 'There is no such role.',
  'last-administrator': 'This is the last active administrator. Add another one first.', 'administrator-fixed': 'The role administrator always sees everything.',
};

const waiting = [];
const lines = [];
let keyboard = null;
let hidden = false;

/** Asks one question. A password comes from the keyboard or a pipe only, never from the command line, and is not shown. */
function ask(question, secret = false) {
  if (!keyboard) {
    // Everything the terminal shows while somebody types goes through here, so this is the place to leave it out.
    const screen = new Writable({ write(chunk, _, done) { if (!hidden) process.stdout.write(chunk); done(); } });
    keyboard = createInterface({ input: process.stdin, output: screen, terminal: process.stdin.isTTY ?? false, historySize: 0 });
    // What is typed before the next question appears could be a password, so it is not shown.
    keyboard.on('line', (line) => { hidden = true; const next = waiting.shift(); if (next) next(line); else lines.push(line); });
    keyboard.on('close', () => { for (const next of waiting.splice(0)) next(null); });
    keyboard.on('SIGINT', () => keyboard.close());
  }
  process.stdout.write(question);
  hidden = secret;
  return new Promise((resolve) => {
    const answer = (line) => {
      hidden = true;
      if (secret) process.stdout.write('\n');
      if (line === null) { console.error('Stopped.'); process.exit(1); }
      resolve(line);
    };
    if (lines.length) {
      if (!secret) process.stdout.write(`${lines[0]}\n`);
      answer(lines.shift());
    } else waiting.push(answer);
  });
}

async function newPassword() {
  for (;;) {
    const first = await ask('Password (not shown while you type): ', true);
    const second = await ask('The same password again: ', true);
    if (first === second) return first;
    console.log('They are different. Please try again.');
  }
}

async function run(accounts, [command, ...args]) {
  const by = { username: 'users command' };
  switch (command) {
    case 'add': {
      const anyone = (await accounts.users()).length > 0;
      if (!anyone) console.log('There are no users yet. The first one becomes an administrator.');
      const username = args[0] ?? await ask('User name: ');
      const role = anyone ? args[1] ?? await ask('Role (administrator, superuser, user): ') : 'administrator';
      await accounts.addUser({ username, role, name: username, password: await newPassword() }, by);
      console.log(`Added ${username} as ${role}.`);
      return;
    }
    case 'list': {
      for (const u of await accounts.users()) console.log(`${u.username.padEnd(24)} ${u.role.padEnd(16)} ${u.disabled ? 'disabled' : 'active'}`);
      console.log('\nRoles:');
      for (const r of await accounts.roles()) console.log(`${r._id.padEnd(24)} ${r.groups === null ? 'all cameras' : `cameras of: ${r.groups.join(', ') || 'no group'}`}`);
      return;
    }
    case 'password': await accounts.setPassword(args[0] ?? '', await newPassword(), by); console.log('Changed. The user must sign in again.'); return;
    case 'role': await accounts.changeUser(args[0] ?? '', { role: args[1] }, by); console.log('Changed.'); return;
    case 'disable': await accounts.changeUser(args[0] ?? '', { disabled: true }, by); console.log('Disabled.'); return;
    case 'enable': await accounts.changeUser(args[0] ?? '', { disabled: false }, by); console.log('Enabled.'); return;
    case 'groups': {
      if (!args[1]) { console.log(HELP); return; }
      await accounts.setGroups(args[0], args[1] === 'all' ? null : args[1].split(',').map((g) => g.trim()).filter(Boolean), by);
      console.log('Changed.');
      return;
    }
    case 'audit':
      for (const e of (await accounts.lastAudit(Number(args[0]) || 50)).reverse()) {
        console.log(`${e.at.toLocaleString('sv-SE', { timeZone: 'Asia/Jerusalem' })}  ${e.action.padEnd(18)} ${(e.username ?? '').padEnd(20)} ${e.ip ?? ''} ${e.detail ? JSON.stringify(e.detail) : ''}`);
      }
      return;
    default: console.log(HELP);
  }
}

let code = 0;
let db;
try {
  const { uri } = loadConfig(process.env.ARCHIVON_CONFIG ?? '').database;
  if (!uri) throw new ConfigError('No database is set in the settings file.');
  db = new Database(uri);
  await run(new Accounts(db), process.argv.slice(2));
} catch (e) {
  code = 1;
  if (e instanceof AccountError) console.error(SAY[e.code] ?? e.code);
  else if (e instanceof ConfigError) console.error(e.message);
  else if (isDatabaseError(e)) console.error('The database can not be reached. Archivon must be running: npm run dev');
  else throw e;
} finally {
  await db?.close();
}
process.exit(code);
