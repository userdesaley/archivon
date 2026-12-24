import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { secretFits } from '../../recorder/input.js';
import { originOf } from '../../shared/camera-address.js';

const MOST = 1 << 20;
const LIMIT_MS = 4_000;

/** Until which moment the pieces in a playlist reach, in ms, or null when the camera doesn't say. {end} or {next}: another list. */
export function readPlaylist(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines[0] !== '#EXTM3U') return { end: null };
  let time = null;
  let seconds = 0;
  for (const [i, line] of lines.entries()) {
    if (line.startsWith('#EXT-X-STREAM-INF')) return { next: lines.slice(i + 1).find((l) => l && !l.startsWith('#')) ?? null };
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { const t = Date.parse(line.slice(25)); time = Number.isFinite(t) ? t : null; } else if (line.startsWith('#EXTINF:')) seconds = Number.parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith('#') && time !== null) time += seconds * 1_000;
  }
  return { end: time };
}

/** Asks a camera for its list, with its own login and only at its own address. */
function fetchText(url, { login, ca, anyCertificate }) {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const req = (secure ? https : http).get(url, { timeout: LIMIT_MS, signal: AbortSignal.timeout(LIMIT_MS), headers: login ? { authorization: login } : {}, ...(secure ? { ca, rejectUnauthorized: !anyCertificate } : {}) }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`the camera answered ${res.statusCode}`)); return; }
      let text = '';
      res.setEncoding('utf8').on('data', (d) => { text += d; if (text.length > MOST) req.destroy(new Error('the list is too long')); }).on('end', () => resolve(text)).on('error', reject);
    });
    req.on('error', reject);
  });
}

/** The end of the newest piece that an HLS camera offers now, by the clock of the camera, or null. */
export async function newestEnd(source, secret, dataDir) {
  if (!secretFits(source, secret)) return null;
  const login = source.user === undefined ? null : `Basic ${Buffer.from(`${source.user}:${secret.password ?? ''}`).toString('base64')}`;
  const ca = source.url.startsWith('https:') && !source.anyCertificate ? await readFile(path.join(dataDir, 'state', 'authorities.pem')).catch(() => undefined) : undefined;
  let url = new URL(source.secretEnd ? `${originOf(source.url)}${secret.end}` : source.url);
  const { origin } = url;
  for (let i = 0; i < 2; i += 1) {
    const { end, next } = readPlaylist(await fetchText(url, { login, ca, anyCertificate: source.anyCertificate }));
    if (!next) return end ?? null;
    url = new URL(next, url);
    if (url.origin !== origin) return null;                      // the login is for the camera only
  }
  return null;
}

const KEPT = 8;
const EVERY_MS = 4_000;
/** Further than this the clock of the camera must be wrong. */
const AHEAD = 3_000;
const BEHIND = 180_000;

/**
 * How late the pictures of a camera already are when they reach this computer. A camera that sends in pieces is always
 * some seconds late, and only its own list can tell how many.
 */
export class PieceDelay {
  #ask; #samples = []; #stream = null; #busy = false; #next = 0;

  /** `ask()` gives the end of the newest piece, or null. */
  constructor(ask) { this.#ask = ask; }

  look(follower, now) {
    if (follower.stream !== this.#stream) { this.#stream = follower.stream; this.#samples = []; }
    if (this.#busy || now < this.#next || this.#stream === null) return;
    this.#busy = true;
    const stream = this.#stream;
    this.#ask().then((end) => {
      if (end === null || follower.stream !== stream || follower.last === null) return;
      this.#samples = [...this.#samples, end - follower.last / 90].slice(-KEPT);
    }).catch(() => { /* without an answer it stays with what is known */ }).finally(() => { this.#busy = false; this.#next = Date.now() + EVERY_MS; });
  }

  /**
   * When the time 0 of the stream was. null: the clock of the camera is wrong, so nobody knows. The newest piece in the
   * list may not be here yet, which makes a sample too late, so the earliest one is right.
   */
  zero(follower) {
    if (!this.#samples.length || follower.zero === null) return follower.zero;
    const real = Math.min(...this.#samples);
    const late = follower.zero - real;
    return late < -AHEAD || late > BEHIND ? null : Math.min(real, follower.zero);
  }
}
