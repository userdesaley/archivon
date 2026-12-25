import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { findFfmpeg } from '../../recorder/ffmpeg.js';
import { AccountError, Accounts, checkNewUser } from '../../shared/accounts.js';
import { parseConfig } from '../../shared/config.js';
import { Database } from '../../shared/database.js';
import { ownUri } from '../../shared/own-database.js';
import { Patience } from '../../shared/patience.js';
import { writeWhole } from '../../shared/write-whole.js';
import { MARKER } from '../../mover/place.js';
import { getMongodb, MONGODB } from './get-mongodb.js';

const run = promisify(execFile);
const mongoFolder = (program) => path.join(program, 'mongodb', MONGODB.version);
const GB = 1e9;
const KEEP_VERSIONS = 3;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9a-z.]+)?$/;
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
export const TIMES = { startMs: 120_000, steadyMs: 60_000, lookMs: 1_000 };

/** Something a person must correct or decide. Shown without a stack trace. */
export class SetupError extends Error {}

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const readJson = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const hashFile = async (file) => { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); };
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The settings of WinSW for this version of the program. */
export function serviceXml({ name, title, program, data, version }) {
  const app = path.join(program, 'versions', version);
  return `<!-- Made by the installer of Archivon. An update replaces it. -->
<service>
  <id>${escapeXml(name)}</id>
  <name>${escapeXml(title)}</name>
  <description>Records camera streams and plays them back</description>
  <executable>${escapeXml(path.join(app, 'node', 'node.exe'))}</executable>
  <arguments>${escapeXml(`"${path.join(app, 'server', 'src', 'supervisor', 'main.js')}" --config "${path.join(data, 'app.json')}"`)}</arguments>
  <workingdirectory>${escapeXml(path.join(app, 'server'))}</workingdirectory>
  <logpath>${escapeXml(path.join(data, 'logs'))}</logpath>
  <!-- Archivon writes its own logs. This catches only what a program says that dies before it can do so. -->
  <log mode="reset"/>
  <outfiledisabled>true</outfiledisabled>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <hidewindow>true</hidewindow>
  <stoptimeout>130 sec</stoptimeout>
  <!-- Archivon stops its own parts in the right order, and the database last. The other way round, they would be killed. -->
  <stopparentprocessfirst>true</stopparentprocessfirst>
  <onfailure action="restart" delay="10 sec"/>
  <resetfailure>1 hour</resetfailure>
</service>
`;
}

/**
 * Installs, updates and removes Archivon. `windows` does what needs Windows; `say` shows one line.
 * `source` is the folder "program" of the unpacked package.
 *
 *   <program>\versions\<version>\   the program, one folder for each version
 *   <program>\mongodb\<version>\    MongoDB, when the installer fetched it
 *   <program>\service\              WinSW and its settings, which name the version that runs
 *   <program>\installed.json        {name, data, version, earlier}
 *   <program>\change.json           only while an update is not finished
 */
export class Setup {
  #getMongodb; #windows; #say; #source; #times; #logCopies;

  constructor({ windows, say = () => {}, source, times = {}, logCopies = os.tmpdir(), fetchMongodb = getMongodb }) { this.#getMongodb = fetchMongodb; this.#logCopies = logCopies; this.#windows = windows; this.#say = say; this.#source = source; this.#times = { ...TIMES, ...times }; }

  // --- the package

  /** Makes sure that nothing in the package was lost or changed. Returns its version. */
  async checkPackage() {
    const manifest = await readJson(path.join(this.#source, 'manifest.json'));
    if (!manifest || !VERSION.test(manifest.version)) throw new SetupError('The package is not complete: its list of files is missing. Please unpack the ZIP file again.');
    for (const [f, sha] of Object.entries(manifest.files)) {
      if (await hashFile(path.join(this.#source, ...f.split('/'))).catch(() => null) !== sha) throw new SetupError(`The package is damaged: ${f}. Please download and unpack it again.`);
    }
    return manifest.version;
  }

  /** Looks at everything that installing needs. Returns {problems, notes}, and changes nothing. */
  async look(a) {
    const problems = [];
    const notes = [];
    const w = this.#windows;
    if (!NAME.test(a.name)) problems.push('The name of the service may have small letters, digits and hyphens only.');
    if (!await w.isAdministrator()) problems.push('Administrator rights are needed: open PowerShell with "Run as administrator".');
    const { build, x64, net } = await w.system();
    if (!x64 || build < 14393) problems.push('64-bit Windows 10, Windows Server 2016 or a later one is needed.');
    if (net < 394254) problems.push('.NET Framework 4.6.1 or later is needed. Windows Update has it.');
    if (await w.serviceState(a.name) !== null) problems.push(`There is already a service called "${a.name}". Use "update" for a newer version, or "remove" first.`);
    const there = await readJson(path.join(a.program, 'installed.json')).catch(() => ({}));
    const isEmpty = async (d) => !(await readdir(d).catch(() => [])).length;
    if (there?.unfinished) problems.push(`An installation in ${a.program} was broken off. Use "remove" first.`);
    else if (there) problems.push(`Archivon is already installed in ${a.program}.`);
    else if (!await isEmpty(a.program)) problems.push(`The folder ${a.program} has something else in it.`);
    if (a.recordings) {
      if (await w.freeBytes(a.recordings).catch(() => null) === null) problems.push(`This folder can not be used: ${a.recordings}`);
      if (isInside(a.recordings, a.program) || isInside(a.recordings, a.data) || isInside(a.data, a.recordings)) problems.push(`Recordings need a folder of their own: ${a.recordings}`);
    }
    if (a.admin) try { checkNewUser(a.admin); } catch (e) { if (!(e instanceof AccountError)) throw e; problems.push(e.code === 'bad-username' ? 'The user name may have letters, digits and . _ @ - inside, up to 64 characters.' : 'The password needs at least 10 characters, and 72 bytes at most.'); }
    for (const [what, d] of [['The program', a.program], ['The data folder', a.data], ['The working folder', a.workDir], ['The folder for recordings', a.recordings ?? '']]) if (/^[\\/]{2}/.test(d)) problems.push(`${what} must be on this computer: ${d}`);
    if (!existsSync(path.join(a.data, 'app.json'))) {
      const others = (await readdir(a.data).catch(() => [])).filter((n) => !STAYS.has(n));
      if (others.length) problems.push(`The folder ${a.data} has something else in it: ${others.slice(0, 5).join(', ')}`);
    } else notes.push(`${a.data} has the data of an earlier installation. It is used again, with its settings.`);
    try { notes.push(`FFmpeg: ${(await findFfmpeg(a.ffmpegDir)).version}`); } catch (e) { problems.push(`FFmpeg can not be used: ${e.message}`); }
    if (a.fetchMongodb) notes.push(`MongoDB ${MONGODB.version} comes from ${new URL(MONGODB.url).host}`);
    else try {
      const { stdout } = await run(a.mongod ?? '', ['--version'], { windowsHide: true });
      const version = stdout.match(/db version v([\d.]+)/)?.[1];
      if (!version || parseInt(version, 10) < 7) problems.push(`MongoDB 7 or later is needed, but this is ${version ?? 'something else'}: ${a.mongod}`); else notes.push(`MongoDB: ${version}`);
    } catch { problems.push(`MongoDB was not found${a.mongod ? `: ${a.mongod}` : ''}. Install MongoDB Community 8; its own service is not needed.`); }
    for (const [what, port] of [['the address on this computer', a.localPort], ['the database', a.databasePort], ...(a.network ? [['other computers', a.network.port]] : [])]) {
      if (!await w.isPortFree(port)) problems.push(`The port ${port} for ${what} is used by another program.`);
    }
    if (new Set([a.localPort, a.databasePort, a.network?.port]).size < (a.network ? 3 : 2)) problems.push('Each port may be used only once.');
    const free = await w.freeBytes(a.data).catch(() => 0);
    if (free < 5 * GB) problems.push(`Only ${(free / GB).toFixed(1)} GB are free for ${a.data}. At least 5 GB are needed.`);
    const work = await w.freeBytes(a.workDir).catch(() => null);
    if (work === null) problems.push(`This folder can not be used: ${a.workDir}`);
    else if (work < 50 * GB) notes.push(`Only ${(work / GB).toFixed(0)} GB are free for the working folder. A hundred cameras need about 45 GB for each hour in which the storage can't be reached.`);
    try { this.configOf(a); } catch (e) { problems.push(e.message); }
    return { problems, notes };
  }

  /** app.json for these answers, after the same check as at every start. */
  configOf(a) {
    const config = {
      dataDir: '.', web: { host: '127.0.0.1', port: a.localPort, basePath: '/', ...(a.network ? { network: { host: '0.0.0.0', port: a.network.port, names: a.network.names, certificate: a.network.certificate } } : {}) },
      logs: { level: 'info', maxFileMb: 100, keepFiles: 14 }, recorder: { ffmpegDir: a.ffmpegDir, workDir: a.workDir, minFreeGb: 5 },
      database: { own: { mongod: a.mongod, port: a.databasePort } }, backup: { dir: a.backupDir },
    };
    parseConfig(JSON.stringify(config), path.join(a.data, 'app.json'));
    return config;
  }

  /** The answers of an earlier installation, whose data folder is still there. Only the firewall has to be asked again. */
  async earlierAnswers(a) {
    if (!existsSync(path.join(a.data, 'app.json'))) return null;
    const file = path.join(a.data, 'app.json');
    const c = parseConfig(await readFile(file, 'utf8'), file);
    if (!c.database.own) throw new SetupError(`${file} was not made by the installer.`);
    const { mongod } = c.database.own;
    return { ...a, recordings: null, admin: null, fetchMongodb: !existsSync(mongod) && Boolean(a.fetchMongodb), localPort: c.web.port, databasePort: c.database.own.port, mongod, ffmpegDir: c.recorder.ffmpegDir, workDir: c.recorder.workDir, backupDir: c.backup.dir && path.resolve(a.data, c.backup.dir), network: c.web.network ? { port: c.web.network.port, names: c.web.network.names, certificate: c.web.network.certificate } : null };
  }

  // --- installing

  async #copyProgram(program, version) {
    const target = path.join(program, 'versions', version);
    const part = `${target}.part`;
    await rm(part, { recursive: true, force: true });
    await cp(this.#source, part, { recursive: true });
    await rm(target, { recursive: true, force: true });
    await rename(part, target);                                  // a folder with the name of a version is always complete
    return target;
  }

  /** The settings for WinSW. This one file decides which version starts, and it is always whole. */
  async #point(program, { name, title, data }, version) {
    const service = path.join(program, 'service');
    await mkdir(service, { recursive: true });
    await writeWhole(path.join(service, `${name}.xml`), serviceXml({ name, title, program, data, version }));
    return path.join(service, `${name}.exe`);
  }

  /** Installs with these answers. When a step fails, the ones before it are taken back. */
  async install(answers) {
    const a = answers.fetchMongodb ? { ...answers, mongod: path.join(mongoFolder(answers.program), 'mongod.exe') } : answers;
    const version = await this.checkPackage();
    const { problems } = await this.look(a);
    if (problems.length) throw new SetupError(problems.join('\n'));
    const begin = Date.now();
    const undo = [];
    const step = async (text, job, back) => { this.#say(text); if (back) undo.push(back); return job(); };
    const w = this.#windows;
    const had = { program: existsSync(a.program), data: existsSync(a.data), settings: existsSync(path.join(a.data, 'app.json')), names: await readdir(a.data).catch(() => []) };
    const outside = [...new Set([a.workDir, a.backupDir, a.recordings])].filter((d) => d && !isInside(d, a.data)).map((dir) => ({ dir, fresh: !existsSync(dir) }));
    const record = path.join(a.program, 'installed.json');
    const installed = { name: a.name, title: a.title, data: a.data, version, earlier: [], workDir: a.workDir, backupDir: a.backupDir, recordings: a.recordings ?? null, firewall: Boolean(a.firewall?.length) };
    try {
      undo.push(async () => { if (had.program) for (const n of PROGRAM) await rm(path.join(a.program, n), { recursive: true, force: true }); else await rm(a.program, { recursive: true, force: true }); });
      // First of all, so that "remove" can clean up when the power fails in the middle.
      await mkdir(a.program, { recursive: true });
      await writeWhole(record, JSON.stringify({ ...installed, unfinished: true }));
      // Before everything else, because it can fail on this computer.
      if (a.fetchMongodb) await this.#getMongodb({ folder: mongoFolder(a.program), beside: a.beside, say: this.#say });
      await step('Copying the program …', () => this.#copyProgram(a.program, version));
      await step('Making the folders and settings …', async () => {
        // Its passwords must never be readable for others, not even for a moment.
        await mkdir(a.data, { recursive: true });
        await w.protect(a.data);
        for (const d of [path.join(a.data, 'logs'), path.join(a.data, 'state'), a.workDir, ...(a.backupDir ? [a.backupDir] : []), ...(a.recordings ? [a.recordings] : [])]) await mkdir(d, { recursive: true });
        if (!had.settings) await writeWhole(path.join(a.data, 'app.json'), `${JSON.stringify(this.configOf(a), null, 2)}\n`);
        else {
          const config = await readJson(path.join(a.data, 'app.json'));
          if (config.database.own.mongod !== a.mongod) { config.database.own.mongod = a.mongod; await writeWhole(path.join(a.data, 'app.json'), `${JSON.stringify(config, null, 2)}\n`); }
        }
        const locations = path.join(a.data, 'locations.json');
        if (a.recordings && !existsSync(locations)) await writeWhole(locations, `${JSON.stringify([{ id: randomUUID(), name: a.recordingsName ?? 'Recordings', root: a.recordings, default: true }], null, 2)}\n`);
      }, async () => {
        // Only what was not there before, and never a folder that has something of somebody else in it.
        if (!had.data) await rm(a.data, { recursive: true, force: true });
        else if (!had.settings) for (const n of await readdir(a.data)) if (!had.names.includes(n)) await rm(path.join(a.data, n), { recursive: true, force: true });   // backups of an earlier installation stay
        for (const { dir, fresh } of outside) if (fresh) await rmdir(dir).catch(() => {});                                         // only when nothing is in it
      });
      const wrapper = await this.#point(a.program, a, version);
      await step('Making the Windows service …', async () => {
        await copyFile(path.join(a.program, 'versions', version, 'service', 'winsw.exe'), wrapper);
        await w.createService(a.name, wrapper);
      }, async () => { if (await w.serviceState(a.name) !== null) { await w.stopService(a.name); await w.deleteService(a.name); await this.#forget(a.name); } });
      await step('Setting the rights …', async () => {
        await w.protect(a.data, a.name);
        // A folder that somebody uses already keeps its rights, and the service is added.
        for (const { dir, fresh } of outside) await (fresh ? w.protect(dir, a.name) : w.allow(dir, a.name));
      });
      if (a.network && a.firewall?.length) await step('Opening the firewall …', () => w.openFirewall(a.name, a.network.port, a.firewall), () => w.closeFirewall(a.name));
      await step('Starting Archivon …', () => this.#start(a));
      await this.#waitUntilSteady(a, version, 0);
      if (a.admin) await step('Adding the administrator …', () => this.#addAdministrator(a));
      const result = { version, ...await this.#openAsOthers(a) };
      await writeWhole(record, `${JSON.stringify(installed, null, 2)}\n`);
      return result;
    } catch (e) {
      this.#say('It failed. What was done is taken back …');
      const why = await this.#lastErrors(a.data, begin, e.message);
      const left = [];
      for (const back of undo.reverse()) { try { await back(); } catch (x) { left.push(x.message); } }
      throw Object.assign(new SetupError(`Archivon was not installed: ${e.message}${why}${left.length ? `\nThis could not be taken back: ${left.join('; ')}` : '\nEverything is as it was before.'}`), { cause: e });
    }
  }

  async #addAdministrator({ data, databasePort, admin }) {
    const db = new Database(ownUri({ dataDir: data, database: { own: { port: databasePort } } }));
    try { await new Accounts(db).addUser({ ...admin, role: 'administrator' }, { username: 'setup' }); } finally { await db.close(); }
  }

  /** The file for other computers, and whether HTTPS works with the name that people will type. */
  async #openAsOthers({ data, program, network }) {
    if (!network) return { address: null };
    const address = `https://${network.names[0]}${network.port === 443 ? '' : `:${network.port}`}/`;
    if (network.certificate !== 'own') return { address };
    const authority = path.join(program, 'for other computers', 'archivon-authority.crt');
    await mkdir(path.dirname(authority), { recursive: true });
    let ca = null;
    for (const patience = new Patience(20_000); !ca && !patience.over; await wait(300)) ca = await readFile(path.join(data, 'certificate', 'authority.crt'), 'utf8').catch(() => null);
    if (!ca) throw new Error('the certificate was not made, see the log of the web server');
    await writeWhole(authority, ca);
    const status = await new Promise((resolve) => {
      const req = https.get({ host: '127.0.0.1', port: network.port, path: '/health', servername: network.names.find((n) => /[a-z]/.test(n)) ?? '', headers: { host: network.names[0] }, ca, agent: false, timeout: 10_000, ...(network.names.some((n) => /[a-z]/.test(n)) ? {} : { checkServerIdentity: () => undefined }) }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', (e) => resolve(e.message)); req.on('timeout', () => req.destroy(new Error('no answer')));
    });
    if (status !== 200) throw new Error(`HTTPS does not work: ${status}`);
    return { address, authority };
  }

  /** What Archivon wrote last about errors, and a copy of its logs, because taking back may delete them. Never throws. */
  async #lastErrors(data, since, reason) {
    try {
      const logs = path.join(data, 'logs');
      const errors = [];
      for (const f of await readdir(logs)) {
        if (!/^archivon-(?:supervisor|recorder|indexer|mover|web)\.\d+\.log$/.test(f)) continue;
        for (const line of (await readFile(path.join(logs, f), 'utf8')).split('\n').slice(-500)) {
          try { const x = JSON.parse(line); if (x.level === 'error' || x.level === 'fatal') errors.push({ at: new Date(x.time).getTime(), text: [x.part, x.worker, x.msg, x.why ?? x.err?.message].filter(Boolean).join(': ') }); } catch { /* not an entry */ }
        }
      }
      for (const f of (await readdir(logs)).filter((n) => n.endsWith('.err.log'))) {
        const said = (await readFile(path.join(logs, f), 'utf8')).split('\n').filter((l) => /\b\w*Error\b/.test(l)).slice(-2);
        for (const text of said) errors.push({ at: Date.now(), text: text.trim() });
      }
      if (!(await readdir(logs)).length) return '';
      const copy = path.join(this.#logCopies, `archivon-logs-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}`);
      await cp(logs, copy, { recursive: true });
      await writeFile(path.join(copy, 'setup.log'), `${new Date().toISOString()} ${reason}\n`);
      const last = [...new Set(errors.filter((x) => x.at >= since).sort((x, y) => x.at - y.at).map((x) => x.text.slice(0, 300)))].slice(-5);
      return `${last.length ? `\nThe last errors were:\n  ${last.join('\n  ')}` : ''}\nA copy of the logs is in ${copy}`;
    } catch { return ''; }
  }

  /** Starts the service. What an earlier run had noted about itself must not count for this one. */
  async #start({ name, data }) {
    await rm(path.join(data, 'state', 'running.json'), { force: true });
    await this.#windows.startService(name);
  }

  /** Good means: this version, with its database, all parts running, and none of them started again for a while. */
  async #waitUntilSteady({ data }, version, steadyMs = this.#times.steadyMs) {
    const patience = new Patience(this.#times.startMs);
    let good = null;
    let last = null;
    let noted = null;                                             // since when its note has not changed
    while (!patience.over) {
      const s = await readJson(path.join(data, 'state', 'running.json')).catch(() => null);
      last = s?.version === version ? s : null;
      const restarts = last?.parts.reduce((n, p) => n + p.restarts, 0);
      if (last && last.at !== noted?.at) noted = { at: last.at, old: new Patience(60_000) };
      if (last && last.database && !noted.old.over && last.parts.every((p) => p.state === 'running')) {
        if (good?.restarts !== restarts) good = { restarts, watched: new Patience(steadyMs) };
        if (good.watched.over) return;
      } else good = null;
      await wait(this.#times.lookMs);
    }
    throw new Error(last ? `not all parts run: ${last.database ? '' : 'database not ready, '}${last.parts.map((p) => `${p.name} ${p.state}${p.restarts ? ` (${p.restarts} restarts)` : ''}`).join(', ')}. See ${path.join(data, 'logs')}` : `Archivon did not start. See ${path.join(data, 'logs')}`);
  }

  // --- updating

  async #installed(program) {
    const i = await readJson(path.join(program, 'installed.json'));
    if (!i) throw new SetupError(`Archivon is not installed in ${program}.`);
    return i;
  }

  /** The folders that the service writes into, for another account. */
  async foldersOf(program) { const i = await this.#installed(program); return { name: i.name, folders: [...new Set([i.data, i.workDir, i.backupDir, i.recordings].filter((d) => d && existsSync(d)))] }; }

  /**
   * Changes to the version in this package. If it doesn't run well, the old one comes back by itself.
   * `backup(installed)` makes a backup with the version that is installed.
   */
  async update(program, { backup }) {
    const to = await this.checkPackage();
    let installed = await this.#installed(program);
    const { name } = installed;
    if (!await this.#windows.isAdministrator()) throw new SetupError('Administrator rights are needed: open PowerShell with "Run as administrator".');
    const open = await readJson(path.join(program, 'change.json'));
    if (open?.to === installed.version) await rm(path.join(program, 'change.json'), { force: true });   // only the very last step was missing
    else if (open) { this.#say(`The last update to ${open.to} was broken off. Going back to ${open.from} first …`); await this.#goBack(program, installed, open.from); installed = await this.#installed(program); }
    if (to === installed.version) throw new SetupError(`Version ${to} is installed already.`);
    if (installed.unfinished) throw new SetupError('The installation was broken off. Use "remove" first, and then "install".');
    const from = installed.version;

    this.#say(`Copying version ${to} …`);
    await this.#copyProgram(program, to);
    if (await this.#windows.serviceState(name) !== 'running') {
      // The backup needs the database, which runs only together with Archivon.
      this.#say('Starting Archivon …');
      await this.#windows.stopService(name);
      await this.#start(installed);
      try { await this.#waitUntilSteady(installed, from, 0); } catch (e) { throw new SetupError(`Archivon ${from} was stopped and could not be started for the backup, so nothing was changed: ${e.message}${await this.#lastErrors(installed.data, 0, e.message)}`); }
    }
    this.#say('Making a backup …');
    await backup(installed);
    const change = path.join(program, 'change.json');
    await writeWhole(change, JSON.stringify({ from, to }));
    const begin = Date.now();
    try {
      this.#say(`Changing from ${from} to ${to}. Recording stops for a moment …`);
      await this.#windows.stopService(name);
      await this.#point(program, installed, to);
      await this.#start(installed);
      await this.#waitUntilSteady(installed, to, 0);
      const stoppedMs = Date.now() - begin;
      this.#say(`It runs. Watching it for ${Math.round(this.#times.steadyMs / 1000)} seconds …`);
      await this.#waitUntilSteady(installed, to);
      const earlier = [from, ...installed.earlier.filter((v) => v !== to && v !== from)].slice(0, KEEP_VERSIONS - 1);
      await writeWhole(path.join(program, 'installed.json'), `${JSON.stringify({ ...installed, version: to, earlier }, null, 2)}\n`);
      await rm(change, { force: true });
      for (const v of await readdir(path.join(program, 'versions'))) if (v !== to && !earlier.includes(v)) await rm(path.join(program, 'versions', v), { recursive: true, force: true }).catch(() => {});
      return { from, to, stoppedMs };
    } catch (e) {
      const why = await this.#lastErrors(installed.data, begin, e.message);
      this.#say(`Version ${to} does not run well: ${e.message}${why}\nGoing back to ${from} …`);
      await this.#goBack(program, installed, from);
      throw Object.assign(new SetupError(`The update to ${to} failed, and version ${from} runs again.\n${e.message}${why}`), { cause: e });
    }
  }

  /** What Windows itself noted about the service. It does no harm, so it never makes an uninstallation fail. */
  async #forget(name) {
    await this.#windows.deleteEventSource(name).catch((e) => this.#say(`An entry in the list of the event log stays: ${e.message}`));
    await this.#windows.deleteProfile(name).catch(() => this.#say(`Windows still holds the empty profile of the service ${name}. After a restart it can be removed in the advanced system settings, under "User Profiles".`));
  }

  async #goBack(program, installed, version) {
    await this.#windows.stopService(installed.name);
    await this.#point(program, installed, version);
    await this.#start(installed);
    await this.#waitUntilSteady(installed, version, 0);
    await rm(path.join(program, 'change.json'), { force: true });
  }

  // --- other computers

  /** Whether other computers may open Archivon, and what they need. Changes nothing. */
  async networkState(program) {
    const { data } = await this.#installed(program);
    const { web } = await readJson(path.join(data, 'app.json'));
    const n = web.network;
    const authority = path.join(program, 'for other computers', 'archivon-authority.crt');
    return {
      others: Boolean(n), port: n?.port ?? 8443, localPort: web.port, own: !n || n.certificate === 'own',
      names: n?.names ?? [this.#windows.hostName(), ...this.#windows.addresses()],
      address: n ? `https://${n.names[0]}${n.port === 443 ? '' : `:${n.port}`}/` : null, authority: n && existsSync(authority) ? authority : null,
    };
  }

  /**
   * Lets other computers in, or keeps them out. Archivon is started again for it. When something fails, everything is as
   * before. Returns the new state and `newCertificate`: the other computers need the file again.
   */
  async setNetwork(program, { others, names, port }) {
    const i = await this.#installed(program);
    const w = this.#windows;
    if (!await w.isAdministrator()) throw new SetupError('Administrator rights are needed: open PowerShell with "Run as administrator".');
    const file = path.join(i.data, 'app.json');
    const before = await readFile(file, 'utf8');
    const config = JSON.parse(before);
    const old = config.web.network;
    if (others) config.web.network = { ...old, port, names, certificate: old?.certificate ?? 'own' }; else delete config.web.network;
    try { parseConfig(JSON.stringify(config), file); } catch (e) { throw new SetupError(e.message.split('\n').slice(1).join('\n') || e.message); }
    if (others && [config.web.port, config.database?.own?.port].includes(port)) throw new SetupError('Each port may be used only once.');
    if (others && port !== old?.port && !await w.isPortFree(port)) throw new SetupError(`The port ${port} for other computers is used by another program.`);
    const crt = () => readFile(path.join(i.data, 'certificate', 'authority.crt'), 'utf8').catch(() => null);
    const had = old ? await crt() : null;
    // A rule for addresses that somebody chose stays, as long as the port is the same.
    const newRule = others ? !(old && i.firewall && old.port === port) : i.firewall;
    const restart = async () => { await w.stopService(i.name); await this.#start(i); await this.#waitUntilSteady(i, i.version, 0); };
    try {
      this.#say('Saving the settings …');
      await writeWhole(file, `${JSON.stringify(config, null, 2)}\n`);
      this.#say('Starting Archivon again …');
      await restart();
      if (others) await this.#openAsOthers({ data: i.data, program, network: config.web.network });
      else await rm(path.join(program, 'for other computers'), { recursive: true, force: true });
      if (newRule) {
        this.#say('Changing the firewall …');
        await w.closeFirewall(i.name);
        if (others) await w.openFirewall(i.name, port, ['LocalSubnet']);
      }
    } catch (e) {
      this.#say('It failed. What was done is taken back …');
      await writeWhole(file, before);
      if (newRule) { await w.closeFirewall(i.name).catch(() => {}); if (old && i.firewall) await w.openFirewall(i.name, old.port, ['LocalSubnet']).catch(() => {}); }
      await restart();
      throw Object.assign(new SetupError(`Nothing was changed: ${e.message}`), { cause: e });
    }
    await writeWhole(path.join(program, 'installed.json'), `${JSON.stringify({ ...i, firewall: others }, null, 2)}\n`);
    return { ...await this.networkState(program), newCertificate: others && config.web.network.certificate === 'own' && had !== await crt() };
  }

  // --- removing

  /**
   * Without its settings, this Archivon is gone for good. So its markers go from the storage folders, and the next one can
   * use them at once. Recordings stay. A folder that can't be reached keeps its marker; it can be taken over on the screen.
   */
  async #unmark(data) {
    const [mine, list] = await Promise.all(['state/installation.json', 'locations.json'].map((f) => readJson(path.join(data, ...f.split('/'))).catch(() => null)));
    if (!mine?.id || !Array.isArray(list)) return;
    await Promise.race([wait(20_000), Promise.all(list.filter((l) => !l.readOnly).map(async ({ root }) => {
      const file = path.join(String(root), MARKER);
      try { if (JSON.parse(await readFile(file, 'utf8')).installation === mine.id) await rm(file); } catch { /* not there, not ours, or away */ }
    }))]);
  }

  /**
   * Empties the working folder. Recordings that wait there, perhaps because a storage folder was away, are moved into a
   * storage folder on this computer first. What is no recording and not empty stays, because it is not Archivon's.
   */
  async #clearWork(workDir, roots) {
    if (!existsSync(workDir)) return;
    const all = async () => (await readdir(workDir, { recursive: true, withFileTypes: true })).map((f) => ({ f, file: path.join(f.parentPath, f.name) }));
    const target = roots.find((r) => existsSync(r));
    const into = target && path.join(target, `not sorted ${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}`);
    for (const { f, file } of await all()) {
      if (!f.isFile() || !/\.(?:ts|mp4)$/i.test(f.name)) continue;
      const { size } = await stat(file);
      if (!size) { await rm(file); continue; }
      if (!into) continue;
      const to = path.join(into, path.relative(workDir, file));
      await mkdir(path.dirname(to), { recursive: true });
      try { await rename(file, to); } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        await copyFile(file, to);                                  // another disk
        if ((await stat(to)).size !== size) throw new SetupError(`A recording could not be copied: ${file}`);
        await rm(file);
      }
    }
    // The deepest first. A folder with something in it stays.
    for (const { file } of (await all()).filter(({ f }) => f.isDirectory()).sort((a, b) => b.file.length - a.file.length)) await rmdir(file).catch(() => {});
    await rmdir(workDir).catch(() => {});
  }

  /** Removes the backups that Archivon made, and their folder when nothing else is in it. */
  async #clearBackups(dir) {
    if (!existsSync(dir)) return;
    for (const n of await readdir(dir)) if (BACKUP.test(n)) await rm(path.join(dir, n), { recursive: true, force: true });
    await rmdir(dir).catch(() => {});
  }

  /** Removes service, firewall rule and program. `alsoData`: everything else that Archivon made, too. Recordings always stay. */
  async remove(program, { alsoData = false } = {}) {
    const i = await this.#installed(program);
    if (isInside(this.#source, program)) throw new SetupError('The installer can not remove itself. Start it with install.ps1.');
    if (!await this.#windows.isAdministrator()) throw new SetupError('Administrator rights are needed: open PowerShell with "Run as administrator".');
    if (await this.#windows.serviceState(i.name) !== null) {
      this.#say('Stopping Archivon …');
      await this.#windows.stopService(i.name);
      this.#say('Removing the service …');
      await this.#windows.deleteService(i.name);
    }
    if (i.firewall) await this.#windows.closeFirewall(i.name);
    await this.#forget(i.name);
    const stays = [];
    let now = [];
    if (alsoData) {
      // Both folders can be others now than on the day of the installation.
      const config = await readJson(path.join(i.data, 'app.json')).catch(() => null);
      const list = await readJson(path.join(i.data, 'locations.json')).catch(() => null);
      const roots = [...(Array.isArray(list) ? list.filter((l) => !l.readOnly).sort((a, b) => Number(b.default === true) - Number(a.default === true)).map((l) => String(l.root)) : []), i.recordings].filter((r) => r && !/^[\\/]{2}/.test(r));
      now = [config?.recorder?.workDir, config?.backup?.dir].filter(Boolean).map((x) => path.resolve(i.data, x));
      this.#say('Removing the working folder and the backups …');
      for (const d of new Set([i.workDir, config?.recorder?.workDir].filter(Boolean).map((x) => path.resolve(i.data, x)))) await this.#clearWork(d, roots).catch((e) => this.#say(`Recordings wait in ${d} and stay there: ${e.message}`));
      for (const d of new Set([i.backupDir, config?.backup?.dir].filter(Boolean).map((x) => path.resolve(i.data, x)))) await this.#clearBackups(d).catch((e) => this.#say(`Backups stay in ${d}: ${e.message}`));
      await this.#unmark(i.data);
      this.#say('Removing settings, database and logs …');
      for (const n of await readdir(i.data)) {
        if (DATA.has(n.replace(/\.new$/, '')) || /^before-restore-\d{8}T\d{6}$/.test(n)) await rm(path.join(i.data, n), { recursive: true, force: true });
      }
      if (!(await readdir(i.data)).length) await rm(i.data, { recursive: true }); else stays.push(i.data);
    } else stays.push(i.data);
    for (const d of [i.workDir, i.backupDir, i.recordings, ...now]) if (d && existsSync(d) && !stays.includes(d)) stays.push(d);
    this.#say('Removing the program …');
    for (const n of PROGRAM) await rm(path.join(program, n), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    // A window that is open in this folder holds it.
    await rmdir(program).catch(() => stays.push(program));
    return { stays };
  }
}

/** What the installer makes in the program folder. installed.json goes last, so that a broken off removal can be repeated. */
const PROGRAM = ['versions', 'mongodb', 'service', 'for other computers', 'change.json', 'installed.json'];

const BACKUP = /^archivon-backup-\d{8}T\d{6}(?:\.part)?$/;

/** What Archivon itself makes in its data folder. The working folder and backups have rules of their own. */
const DATA = new Set(['app.json', 'settings.json', 'sources.json', 'locations.json', 'alerts.json', 'deletion.json', 'secrets.json', 'folder-secrets.json', 'branding', 'certificate', 'database', 'logs', 'state', 'reports']);

/** What may stay in the data folder when Archivon is removed with its settings. A new installation goes on beside it. */
const STAYS = new Set(['work', 'backups']);

export function isInside(a, b) { const r = path.relative(path.resolve(b), path.resolve(a)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); }

export async function sizeOf(folder) { let n = 0; for (const f of await readdir(folder, { recursive: true, withFileTypes: true })) if (f.isFile()) n += (await stat(path.join(f.parentPath, f.name))).size; return n; }
