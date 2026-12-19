import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Windows } from '../src/tools/setup/windows.js';
import { press } from './helpers.js';

/** The real program in real processes, but no service of Windows, no rights and no firewall. */
export class TestWindows extends Windows {
  /** When this is set, a service that ends by itself starts again after this time. */
  restartMs = 0;
  services = new Map(); done = []; fail = null; admin = true; facts = { build: 20348, x64: true, net: 528040 }; free = 1e12;

  #do(what, ...more) { this.done.push([what, ...more]); if (this.fail === what) throw new Error(`made to fail: ${what}`); }
  async isAdministrator() { return this.admin; }
  async system() { return this.facts; }
  async freeBytes() { return this.free; }
  async serviceState(name) { const s = this.services.get(name); return s ? (s.child ? 'running' : 'stopped') : null; }
  async createService(name, wrapper) { this.services.set(name, { wrapper, child: null }); this.#do('create', name); }
  async deleteService(name) { this.#do('delete', name); this.services.delete(name); }
  async deleteEventSource(name) { this.#do('event source', name); }
  async deleteProfile(name) { this.#do('profile', name); }
  async protect(folder, name) { this.#do('protect', folder, name); }
  async allow(folder, name) { this.#do('allow', folder, name); }
  async openFirewall(name, port, from) { this.#do('open', name, port, from); }
  async closeFirewall(name) { this.#do('close', name); }

  /** As WinSW does it: what the XML file says, in a console of its own. */
  async startService(name) {
    this.#do('start', name);
    const s = this.services.get(name);
    s.stopping = false;
    const xml = readFileSync(s.wrapper.replace(/exe$/, 'xml'), 'utf8');
    const value = (tag) => xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    assert.ok(existsSync(s.wrapper) && value('stopparentprocessfirst') === 'true');
    s.child = spawn(value('executable'), [value('arguments')], { argv0: `"${value('executable')}"`, cwd: value('workingdirectory'), windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    // A pipe, not the file itself: with an open file Node.js would share the console of the tests, and stopping would stop them too.
    s.child.stderr.pipe(createWriteStream(path.join(value('logpath'), `${name}.err.log`)));
    s.ended = new Promise((resolve) => { s.child.once('exit', resolve); });
    s.ended.then(() => {
      s.child = null;
      if (!this.restartMs || s.stopping) return;
      s.again = setTimeout(() => { if (!s.stopping && this.services.has(name)) this.startService(name); }, this.restartMs);
    });
  }

  async stopService(name) {
    this.done.push(['stop', name]);
    const s = this.services.get(name);
    if (s) { s.stopping = true; clearTimeout(s.again); }
    if (!s?.child) return;
    await press('break', s.child.pid).catch(() => {});             // a broken version may end by itself at this moment
    await s.ended;
  }
}
