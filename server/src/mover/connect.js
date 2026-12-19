import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { shareOf } from '../shared/network-path.js';
import { ROOT } from '../shared/paths.js';
import { PlaceError } from './place.js';

const TOOL = path.join(ROOT, 'server', 'native', 'bin', 'ArchivonConnect.exe');
const REST = 5 * 60_000;
// What Windows answers, for everything that a person can correct.
const WRONG = new Set([86, 1326, 2202]);                          // wrong name or password
const REFUSED = new Set([5, 65, 1240, 1265, 1272, 1311, 1312, 1327, 1328, 1329, 1330, 1331, 1355, 1396, 1907, 1909]);

/** Windows' number for one try to sign in, 0 when it worked. `fresh`: an open connection doesn't count as good. */
export function signIn({ share, user, password, fresh = false, limitMs = 40_000 }) {
  // A name alone means an account on the server itself, as in the window of Windows.
  const name = /[\\@]/.test(user) ? user : `${share.slice(2).split('\\')[0]}\\${user}`;
  return new Promise((resolve, reject) => {
    const child = spawn(TOOL, fresh ? ['new'] : [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), limitMs);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stdin.on('error', () => {});
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => { clearTimeout(timer); resolve(/^\d+$/.test(out) ? Number(out) : 1460); });        // 1460: no answer in time
    child.stdin.end([share, name, password].map((x) => `${Buffer.from(x).toString('base64')}\n`).join(''));
  });
}

/** Why it did not work: 'login-wrong', 'login-refused', 'login-other', 'unreachable', or null when it did. */
export const reasonOf = (code) => (code === 0 ? null : WRONG.has(code) ? 'login-wrong' : REFUSED.has(code) ? 'login-refused' : code === 1219 ? 'login-other' : 'unreachable');

/**
 * Keeps the connection of one storage folder. After a wrong password it waits, because servers lock an account after a
 * few of them.
 */
export class Connection {
  #share; #user; #secret; #attempt; #failed = null;

  constructor({ root, login, secret, attempt = signIn }) { this.#share = shareOf(root); this.#user = login; this.#secret = secret; this.#attempt = attempt; }

  /** Throws a PlaceError when the folder needs a login and it did not work. */
  async open(now = Date.now()) {
    if (!this.#share || !this.#user) return;
    if (this.#secret?.origin !== this.#share) throw new PlaceError('login-missing', 'the password of the network folder is missing');
    if (this.#failed && now - this.#failed.at < REST) throw this.#failed.error;
    const code = await this.#attempt({ share: this.#share, user: this.#user, password: this.#secret.password });
    const reason = reasonOf(code);
    this.#failed = null;
    // Somebody works on this computer and is connected with another name. Perhaps that is enough; the folder will show it.
    if (reason === null || reason === 'login-other') return;
    const error = new PlaceError(reason, `the sign-in to the network folder did not work (Windows ${code})`);
    if (reason !== 'unreachable') this.#failed = { at: now, error };
    throw error;
  }
}

/** Changes when the login changes, without saying what it is. */
export const printOf = (secret) => (secret ? createHash('sha256').update(JSON.stringify(secret)).digest('hex') : '');
