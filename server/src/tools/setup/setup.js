// Installs, updates and removes Archivon as a Windows service. install.ps1 starts it: see HELP.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ROOT } from '../../shared/paths.js';
import { Setup, SetupError } from './setup-work.js';
import { Windows } from './windows.js';

const HELP = `  install.ps1 check     only looks whether everything is there
  install.ps1 install   installs Archivon as a Windows service
  install.ps1 update    changes to the version in this package, with a backup before
  install.ps1 remove    removes it again. Recordings always stay
  install.ps1 allow <folder>           lets the service write into a folder for recordings
  install.ps1 account <domain\\user>   prepares an ordinary account for the service, when a network drive needs one

  --test                a separate test installation with names, folders and ports of its own`;

const programs = process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files';
const dataBase = process.env.ProgramData ?? 'C:\\ProgramData';

function defaults(test) {
  const n = test ? 'Archivon-test' : 'Archivon';
  const data = path.join(dataBase, n);
  return { name: n.toLowerCase(), title: test ? 'Archivon (test)' : 'Archivon', program: path.join(programs, n), data, localPort: test ? 8580 : 8480, databasePort: test ? 27317 : 27217, networkPort: test ? 8543 : 8443, workDir: path.join(data, 'work'), backupDir: path.join(data, 'backups') };
}

function findMongod() {
  const base = path.join(programs, 'MongoDB', 'Server');
  if (!existsSync(base)) return null;
  return readdirSync(base).sort((a, b) => parseFloat(a) - parseFloat(b)).map((v) => path.join(base, v, 'bin', 'mongod.exe')).filter((f) => existsSync(f)).at(-1) ?? null;
}
const findFfmpegDir = () => [...(process.env.PATH ?? '').split(';'), 'C:\\ffmpeg\\bin'].map((d) => d.trim().replace(/^"|"$/g, '')).find((d) => d && existsSync(path.join(d, 'ffmpeg.exe')) && existsSync(path.join(d, 'ffprobe.exe'))) ?? null;

const keyboard = () => createInterface({ input: process.stdin, output: process.stdout });
async function ask(k, question, standard) { const a = (await k.question(`${question}${standard ? ` [${standard}]` : ''}: `)).trim(); return a || standard || ''; }
async function choose(k, question, options) {
  console.log(`\n${question}`);
  options.forEach((o, i) => console.log(`  ${i + 1}  ${o}`));
  for (;;) { const n = Number(await ask(k, 'Number', '1')); if (Number.isInteger(n) && n >= 1 && n <= options.length) return n; }
}

async function firewallQuestion(k, port) {
  const wall = await choose(k, `May the installer open port ${port} in the Windows firewall?`, ['Yes, for this local network only', 'Yes, for addresses that I type', 'No, I do that myself']);
  if (wall !== 2) return wall === 1 ? ['LocalSubnet'] : null;
  const from = (await ask(k, 'Addresses, such as 192.0.2.0/24, with commas')).split(',').map((x) => x.trim()).filter(Boolean);
  if (!from.length || from.some((x) => !/^\d{1,3}(?:\.\d{1,3}){3}(?:\/(?:[89]|[12]\d|3[0-2]))?$/.test(x))) throw new SetupError('The firewall needs addresses such as 192.0.2.0/24.');
  return from;
}

async function questions(d, windows, earlier) {
  const k = keyboard();
  if (earlier) {
    const firewall = earlier.network ? await firewallQuestion(k, earlier.network.port) : null;
    k.close();
    return { ...earlier, firewall };
  }
  const a = { ...d, network: null, firewall: null, mongod: findMongod(), ffmpegDir: findFfmpegDir() };
  console.log('Press Enter to take what is in brackets.\n');
  if (!a.ffmpegDir) a.ffmpegDir = await ask(k, 'The folder with ffmpeg.exe and ffprobe.exe');
  if (!a.mongod) a.mongod = await ask(k, 'The program mongod.exe, with its folder');
  a.workDir = path.resolve(await ask(k, 'Working folder for new recordings, on a fast disk of this computer', d.workDir));
  a.backupDir = path.resolve(await ask(k, 'Folder for nightly backups, best on another disk', d.backupDir));
  if (await choose(k, 'Who should be able to open Archivon?', ['Other computers too, with HTTPS', 'Only this computer']) === 1) {
    const names = (await ask(k, 'The names and addresses people will type, with commas', [windows.hostName(), ...windows.addresses()].join(', '))).split(',').map((n) => n.trim().toLowerCase()).filter(Boolean);
    const port = Number(await ask(k, 'Port', String(d.networkPort)));
    const kind = await choose(k, 'Which certificate?', ['Make one. You then install one file on each computer that opens Archivon', 'My organisation gave me a PFX file', 'My organisation gave me a certificate and a key as PEM files']);
    let certificate = 'own';
    if (kind === 2) { certificate = { pfx: path.resolve(await ask(k, 'The PFX file')) }; const p = await ask(k, 'Its password (Enter if there is none)'); if (p) certificate.passphrase = p; }
    if (kind === 3) certificate = { cert: path.resolve(await ask(k, 'The certificate')), key: path.resolve(await ask(k, 'The key')) };
    a.network = { port, names, certificate };
    a.firewall = await firewallQuestion(k, port);
  }
  k.close();
  return a;
}

/** Runs a program of Archivon with the Node.js of that version, in this window. */
const runTool = (version, program, args, data, quiet = false) => new Promise((resolve) => {
  const app = path.join(program, 'versions', version);
  const child = spawn(path.join(app, 'node', 'node.exe'), [path.join(app, 'server', 'src', 'tools', args[0]), ...args.slice(1)], { stdio: quiet ? ['ignore', 'inherit', 'inherit'] : 'inherit', env: { ...process.env, ARCHIVON_CONFIG: path.join(data, 'app.json') } });
  child.on('error', () => resolve(1)); child.on('exit', (code) => resolve(code ?? 1));
});

function show(a) {
  console.log(`\nThis will be done:
  Windows service     ${a.name}, with an account of its own that is no administrator
  Program             ${a.program}
  Settings, database  ${a.data}
  Working folder      ${a.workDir}
  Backups             ${a.backupDir}, every night
  On this computer    http://127.0.0.1:${a.localPort}/
  Other computers     ${a.network ? `https://${a.network.names[0]}:${a.network.port}/` : 'no'}
  Firewall            ${a.firewall ? `port ${a.network.port}, only from ${a.firewall.join(', ')}` : 'is not changed'}
  Time on this computer: ${new Date().toLocaleString('sv-SE')} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). It must be right, because recordings are named by it.

Nothing else is touched: no other service, no other database, no web server.`);
}

async function main() {
  const { values: o, positionals: [command = 'help', folder] } = parseArgs({ allowPositionals: true, options: { test: { type: 'boolean' }, program: { type: 'string' }, help: { type: 'boolean' } } });
  const windows = new Windows();
  const setup = new Setup({ windows, source: ROOT, say: (line) => console.log(line) });
  const d = defaults(o.test);
  const program = o.program ? path.resolve(o.program) : d.program;
  if (o.help || !['check', 'install', 'update', 'remove', 'allow', 'account'].includes(command)) { console.log(HELP); return; }

  if (command === 'check') {
    const version = await setup.checkPackage();
    const { problems, notes } = await setup.look({ ...d, program, mongod: findMongod(), ffmpegDir: findFfmpegDir(), network: { port: d.networkPort, names: [windows.hostName()], certificate: 'own' } });
    console.log(`Archivon ${version}: the package is complete.`);
    for (const n of notes) console.log(`  ${n}`);
    for (const p of problems) console.log(`  MISSING: ${p}`);
    console.log(problems.length ? 'Please correct this first.' : 'Everything is there.');
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (command === 'install') {
    console.log('Looking …');
    await setup.checkPackage();
    const earlier = await setup.earlierAnswers({ ...d, program });
    if (earlier) console.log(`The settings in ${d.data} are used again.`);
    const a = await questions({ ...d, program }, windows, earlier);
    const { problems, notes } = await setup.look(a);
    for (const n of notes) console.log(`  ${n}`);
    if (problems.length) throw new SetupError(problems.join('\n'));
    show(a);
    const k = keyboard();
    const yes = await ask(k, '\nType "install" and Enter to begin');
    k.close();
    if (yes !== 'install') { console.log('Nothing was changed.'); return; }
    const r = await setup.install(a);
    await copyFile(path.join(ROOT, '..', 'install.ps1'), path.join(program, 'versions', r.version, 'install.ps1')).catch(() => {});
    console.log(`\nArchivon ${r.version} runs.${earlier ? ' The users from before are still there.' : ' Now the first administrator:'}`);
    for (let i = 0; i < 5 && !earlier; i += 1) {
      if (await runTool(r.version, program, ['users.js', 'add'], a.data) === 0) break;
      console.log(i < 4 ? 'Please try again.' : 'There is no administrator yet. See "The first administrator" in INSTALL.md.');
    }
    console.log(`\nDone.\n  On this computer: http://127.0.0.1:${a.localPort}/`);
    if (r.address) console.log(`  Other computers:  ${r.address}`);
    if (r.authority) console.log(`\nInstall this file once on each of the other computers, as a "Trusted Root Certification Authority":\n  ${r.authority}\nIt can vouch only for this server, for no other website.`);
    return;
  }
  if (command === 'update') {
    const r = await setup.update(program, { backup: async (i) => {
      if (!JSON.parse(readFileSync(path.join(i.data, 'app.json'), 'utf8')).backup?.dir) { console.log('No folder for backups is set, so there is no backup.'); return; }
      if (await runTool(i.version, program, ['backup.js'], i.data, true) !== 0) throw new SetupError('The backup failed, so nothing was changed.');
    } });
    console.log(`Archivon ${r.to} runs. Recording stopped for about ${Math.round(r.stoppedMs / 1000)} seconds. Version ${r.from} is kept.`);
    return;
  }
  if (command === 'remove') {
    const k = keyboard();
    const yes = await ask(k, 'This removes the service and the program. Recordings stay. Type "remove" and Enter to go on');
    if (yes !== 'remove') { k.close(); console.log('Nothing was changed.'); return; }
    const data = await ask(k, 'Remove the settings, users and the database too? They can not be brought back without a backup. Type "everything" for yes');
    k.close();
    const { stays } = await setup.remove(program, { alsoData: data === 'everything' });
    console.log(`Removed.${stays.length ? ` These folders stay:\n  ${stays.join('\n  ')}` : ''}`);
    return;
  }
  if (command === 'account') {
    if (!/^[^\\/"<>|:*?[\];=,+]{1,64}\\[^\\/"<>|:*?[\];=,+]{1,64}$/.test(folder ?? '')) throw new SetupError('Give the account as DOMAIN\\user.');
    const { name, folders } = await setup.foldersOf(program);
    for (const f of folders) await windows.allowAccount(f, folder);
    console.log(`${folder} may now use the folders of Archivon.\nNow open "services.msc", the service "${name}", the page "Log On", and enter the account and its password there. Then restart the service.`);
    return;
  }
  if (!folder || !existsSync(folder)) throw new SetupError('Give a folder that exists: install.ps1 allow D:\\Recordings');
  await windows.allow(path.resolve(folder), JSON.parse(readFileSync(path.join(program, 'installed.json'), 'utf8')).name);
  console.log(`The service may now write into ${path.resolve(folder)}.`);
}

try {
  await main();
} catch (e) {
  console.error(`\n${e instanceof SetupError || e.code?.startsWith?.('ERR_PARSE_ARGS') ? e.message : e.stack}`);
  process.exitCode = 1;
}
