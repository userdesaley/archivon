import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Patience } from '../../shared/patience.js';

const run = promisify(execFile);
const SYSTEM = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const exe = (name) => path.join(SYSTEM, name);                    // never a program with the same name from somewhere else
const POWERSHELL = path.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** The number by which Windows knows the account of a service. It follows from the name, also before the service exists. */
export function serviceSid(name) {
  const h = createHash('sha1').update(Buffer.from(name.toUpperCase(), 'utf16le')).digest();
  return `S-1-5-80-${[0, 4, 8, 12, 16].map((i) => h.readUInt32LE(i)).join('-')}`;
}

/** Everything the installer does with Windows. The tests use another one that changes nothing on the computer. */
export class Windows {
  async #run(file, args, options = {}) {
    // Not the time limit of Node.js: after a sleep it would end the program at once.
    const [patience, tooLong] = [new Patience(180_000), new AbortController()];
    const timer = setInterval(() => { if (patience.over) tooLong.abort(); }, 1_000);
    try {
      return (await run(file, args, { windowsHide: true, signal: tooLong.signal, maxBuffer: 1 << 22, ...options })).stdout;
    } catch (e) {
      throw new Error(`${path.basename(file)} ${args[0] ?? ''}: ${(String(e.stdout ?? '') + String(e.stderr ?? '')).trim().slice(0, 400) || e.message}`, { cause: e });
    } finally { clearInterval(timer); }
  }

  /** Values go through the environment, so nothing in them can become a command. */
  #powershell(script, env = {}) { return this.#run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { env: { ...process.env, ...env } }); }

  async isAdministrator() { try { await this.#run(exe('fltmc.exe'), []); return true; } catch { return false; } }

  /** {build, x64, net}: Windows 10 and Server 2016 have the build 14393 or later. `net` is the release of .NET Framework. */
  async system() {
    const out = await this.#run(exe('reg.exe'), ['query', 'HKLM\\SOFTWARE\\Microsoft\\NET Framework Setup\\NDP\\v4\\Full', '/v', 'Release']).catch(() => '');
    return { build: Number(os.release().split('.')[2]), x64: os.arch() === 'x64', net: Number(out.match(/Release\s+REG_DWORD\s+(0x[0-9a-f]+)/i)?.[1] ?? 0) };
  }

  /**
   * The addresses under which others can reach this computer: first those of real network cards, then those for virtual
   * computers inside it. WSL and the default switch of Hyper-V are left out, because their address changes with every
   * start of Windows, and a certificate for it would soon be wrong. From there, the address of a real card works.
   */
  addresses(cards = os.networkInterfaces()) {
    const usable = Object.entries(cards).filter(([name]) => !/^vethernet \((?:wsl|default switch)/i.test(name))
      .flatMap(([name, list]) => list.filter((i) => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map(({ address }) => ({ address, virtual: /vmware|virtualbox|vethernet/i.test(name) })));
    return usable.sort((a, b) => a.virtual - b.virtual).map((x) => x.address);
  }
  hostName() { return os.hostname().toLowerCase(); }

  async freeBytes(folder) {
    for (let d = path.resolve(folder); ; d = path.dirname(d)) {
      try { const s = await statfs(d); return s.bavail * s.bsize; } catch (e) { if (path.dirname(d) === d) throw e; }
    }
  }

  /**
   * Listening for the whole network, even for a moment, makes Windows ask the user about "node.exe". So the port is only
   * opened for this computer, and the list of Windows says whether somebody else has it for the network.
   */
  async isPortFree(port) {
    const lists = await Promise.all(['TCP', 'TCPv6'].map((p) => this.#run(exe('netstat.exe'), ['-an', '-p', p]).catch(() => '')));
    // Its words differ by language, but only a program that listens has the other side 0.0.0.0:0 or [::]:0.
    if (new RegExp(`^\\s*TCP\\s+\\S+:${Number(port)}\\s+(?:0\\.0\\.0\\.0|\\[::\\]):0\\s`, 'm').test(lists.join('\n'))) return false;
    return new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => resolve(true))); });
  }

  // --- the service

  /** 'running', 'stopped', another state, or null when there is no such service. The numbers are the same in every language. */
  async serviceState(name) {
    let out;
    try { out = await this.#run(exe('sc.exe'), ['query', name]); } catch (e) { if (/1060/.test(e.message)) return null; throw e; }
    // "name : number WORD": first the type, then the state.
    const state = [...out.matchAll(/:\s+([0-9a-f]+)\s+[A-Z_]+/g)][1]?.[1];
    return { 1: 'stopped', 2: 'starting', 3: 'stopping', 4: 'running' }[state] ?? 'unknown';
  }

  /** `wrapper` is WinSW with its settings beside it. The service runs as an account of its own without a password. */
  async createService(name, wrapper) {
    await this.#run(wrapper, ['install']);
    await this.#run(exe('sc.exe'), ['config', name, 'obj=', `NT SERVICE\\${name}`]);
    await this.#run(exe('sc.exe'), ['sidtype', name, 'unrestricted']);
  }

  async deleteService(name) { await this.#run(exe('sc.exe'), ['delete', name]); }
  /** WinSW writes into the event log of Windows, which then keeps an entry with the name of the service. */
  async deleteEventSource(name) {
    await this.#powershell(`$k = 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application\\' + $env:A_NAME
      if ((Test-Path -LiteralPath $k) -and (Get-ItemProperty -LiteralPath $k).EventMessageFile -like '*\\EventLogMessages.dll') { Remove-Item -LiteralPath $k }`, { A_NAME: name });
  }

  /**
   * Windows makes a profile for the account of a service, in its folder ServiceProfiles. It is found by the number of the
   * account, never by a name. Windows can hold it for a while after the service has ended, sometimes until a restart.
   */
  async deleteProfile(name, limitMs = 30_000) {
    for (const patience = new Patience(limitMs); ;) {
      try {
        await this.#powershell('Get-CimInstance Win32_UserProfile -Filter "SID=\'$env:A_SID\'" | Remove-CimInstance', { A_SID: serviceSid(name) });
        return;
      } catch (e) { if (patience.over) throw e; }
      await new Promise((resolve) => { setTimeout(resolve, 2_000); });
    }
  }

  async startService(name) { await this.#run(exe('sc.exe'), ['start', name]); }

  async stopService(name, limitMs = 150_000) {
    if (['stopped', null].includes(await this.serviceState(name))) return;
    await this.#run(exe('sc.exe'), ['stop', name]).catch((e) => { if (!/1062/.test(e.message)) throw e; });
    for (const patience = new Patience(limitMs); !patience.over;) {
      if (await this.serviceState(name) === 'stopped') return;
      await new Promise((resolve) => { setTimeout(resolve, 500); });
    }
    throw new Error(`the service ${name} did not stop in time`);
  }

  // --- rights

  /**
   * Only Windows itself, administrators and, when it is given, the service. Numbers instead of names, because names
   * differ by language. Windows accepts the number of a service only when the service exists.
   */
  async protect(folder, service = null) {
    await this.#run(exe('icacls.exe'), [folder, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', ...(service ? ['/grant:r', `*${serviceSid(service)}:(OI)(CI)M`] : []), '/Q']);
  }

  /** Lets the service write into a folder of somebody else. Everything that was allowed before stays. */
  async allow(folder, service) { await this.#run(exe('icacls.exe'), [folder, '/grant', `*${serviceSid(service)}:(OI)(CI)M`, '/Q']); }

  /** The same for an ordinary account, such as ORGANISATION\\archivon. */
  async allowAccount(folder, account) { await this.#run(exe('icacls.exe'), [folder, '/grant', `${account}:(OI)(CI)M`, '/Q']); }

  // --- firewall

  ruleName(service) { return `Archivon (${service})`; }

  /** `from`: 'LocalSubnet', or addresses such as 192.0.2.0/24. Never from everywhere. */
  async openFirewall(service, port, from) {
    await this.#powershell('New-NetFirewallRule -DisplayName $env:A_NAME -Group "Archivon" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $env:A_PORT -RemoteAddress ($env:A_FROM -split ",") | Out-Null', { A_NAME: this.ruleName(service), A_PORT: String(port), A_FROM: from.join(',') });
  }

  /** No rule is fine, too. PowerShell would end with an error when it only looks for one that is not there. */
  async closeFirewall(service) { await this.#powershell('$r = @(Get-NetFirewallRule -DisplayName $env:A_NAME -ErrorAction SilentlyContinue); if ($r.Count) { $r | Remove-NetFirewallRule }; exit 0', { A_NAME: this.ruleName(service) }); }
}
