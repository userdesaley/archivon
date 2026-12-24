// What the Setup window (packaging/setup.iss) needs: its answers come in a file, and the result goes back in another one.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../../shared/paths.js';
import { MongoError } from './get-mongodb.js';
import { SetupError } from './setup-work.js';
import { translate } from './texts.js';

/** Runs a program of Archivon with the Node.js of that version, in this window. */
export const runTool = (version, program, args, data, quiet = false) => new Promise((resolve) => {
  const app = path.join(program, 'versions', version);
  const child = spawn(path.join(app, 'node', 'node.exe'), [path.join(app, 'server', 'src', 'tools', args[0]), ...args.slice(1)], { stdio: quiet ? ['ignore', 'inherit', 'inherit'] : 'inherit', env: { ...process.env, ARCHIVON_CONFIG: path.join(data, 'app.json') } });
  child.on('error', () => resolve(1)); child.on('exit', (code) => resolve(code ?? 1));
});

/** The answers of the window. The file has a password in it, so it is deleted before anything else happens. */
export async function readAnswers(file) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } finally { await rm(file, { force: true }); }
}

/** Makes a backup with the version that is installed. */
export const backupWith = (program) => async (i) => {
  if (!JSON.parse(readFileSync(path.join(i.data, 'app.json'), 'utf8')).backup?.dir) { console.log('No folder for backups is set, so there is no backup.'); return; }
  if (await runTool(i.version, program, ['backup.js'], i.data, true) !== 0) throw new SetupError('The backup failed, so nothing was changed.');
};

/**
 * Does what the window asks. The result file has "good" or "failed" in its first line, then the address on this
 * computer, the one for other computers, the file they need, and after that a text for the user.
 */
export async function fromWindow({ command, given, d, setup, windows, result, source = ROOT }) {
  const finish = (word, address, other, file, text) => writeFile(result, `\uFEFF${[word, address ?? '', other ?? '', file ?? '', translate(text, given.language)].join('\n')}`);
  try {
    if (command === 'install') {
      console.log(translate('Looking …', given.language));
      const names = given.names?.length ? given.names : [windows.hostName(), ...windows.addresses()];
      const certificate = given.pfx ? { pfx: given.pfx, ...(given.pfxPassword ? { passphrase: given.pfxPassword } : {}) } : 'own';
      const firewall = given.others ? ['LocalSubnet'] : null;
      const base = { ...d, mongod: null, fetchMongodb: true, beside: given.beside, ffmpegDir: null };
      const earlier = await setup.earlierAnswers(base);
      const a = earlier ? { ...earlier, firewall: earlier.network ? firewall : null } : {
        ...base, recordings: path.resolve(given.recordings), recordingsName: given.language === 'he' ? 'הקלטות' : 'Recordings', admin: given.admin, firewall,
        workDir: given.workDir ? path.resolve(given.workDir) : d.workDir, backupDir: given.backupDir ? path.resolve(given.backupDir) : d.backupDir,
        localPort: given.localPort ?? d.localPort, network: given.others ? { port: given.networkPort ?? d.networkPort, names, certificate } : null,
      };
      const r = await setup.install(a);
      await copyFile(path.join(source, '..', 'install.ps1'), path.join(d.program, 'versions', r.version, 'install.ps1')).catch(() => {});
      await finish('good', `http://127.0.0.1:${a.localPort}/`, r.address, r.authority, '');
    } else if (command === 'update') {
      const r = await setup.update(d.program, { backup: backupWith(d.program) });
      const i = JSON.parse(readFileSync(path.join(d.data, 'app.json'), 'utf8'));
      await finish('good', `http://127.0.0.1:${i.web.port}/`, null, null, r.to);
    } else if (command === 'remove') {
      const { stays } = await setup.remove(d.program, { alsoData: given.alsoData === true });
      await finish('good', null, null, null, stays.filter((f) => f !== d.program).join('\n'));
    } else throw new SetupError(`unknown: ${command}`);
  } catch (e) {
    await finish('failed', null, null, null, e.message);
    if (!(e instanceof SetupError || e instanceof MongoError)) console.error(e.stack);
    process.exitCode = 1;
  }
}

/** For the window "network access" (packaging/network/Network.cs). The result file is JSON. */
export async function networkFromWindow({ given, program, setup, result }) {
  try {
    if (given.change) {
      const names = String(given.names).split(/[\s,;]+/).map((n) => n.trim().toLowerCase()).filter(Boolean);
      await writeFile(result, JSON.stringify({ good: true, ...await setup.setNetwork(program, { others: given.others === true, names, port: Number(given.port) }) }));
    } else await writeFile(result, JSON.stringify({ good: true, ...await setup.networkState(program) }));
  } catch (e) {
    await writeFile(result, JSON.stringify({ good: false, text: translate(e.message, given.language) }));
    process.exitCode = 1;
  }
}
