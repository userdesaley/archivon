import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { maySee } from '../../shared/permissions.js';
import { Follower } from './follower.js';
import { news } from './frames.js';
import { PieceDelay } from './piece-delay.js';

export const LIVE_TIMING = {
  tickMs: 40,                 // how often the files are looked at
  beatMs: 1_000,
  leaveMs: 5_000,             // a camera that nobody watches any more is read this much longer
  checkMs: 5_000,             // how often the sign-in of a viewer is checked
  deadMs: 15_000,             // a viewer whom nothing reaches for so long is gone
  oldMs: 10_000,              // after this, what the recorder said last is not true any more
  againMs: 10 * 60_000,       // opening the same camera again within this time is not a new line in the audit log
};
const MOST = 64;                                                  // cameras in one window, only against mistakes
const LEAST_ROOM = 256 * 1024;

/**
 * Live pictures for all viewers. Each window has one connection, and says which cameras it wants on it. Each camera is
 * read once, and only while somebody watches it.
 */
export class LiveHub {
  #config; #report; #session; #audit; #limits; #log; #timing; #newestEnd;
  #views = new Map(); #followers = new Map(); #timer = null; #beats = null; #noted = new Map(); #closed = false;

  /**
   * `report()` gives what the recorder said last: {at, cameras}. `session(token)` gives the user, or null.
   * `limits` decides whether this computer has room for one more picture. `newestEnd(id)` asks a camera that sends in
   * pieces how far it is.
   */
  constructor({ config, report, session, audit, limits, log, newestEnd = async () => null, timing = {} }) {
    this.#newestEnd = newestEnd;
    this.#config = config; this.#report = report; this.#session = session; this.#audit = audit; this.#limits = limits; this.#log = log;
    this.#timing = { ...LIVE_TIMING, ...timing };
  }

  // --- viewers

  /** A window begins. The answer stays open until it is closed. */
  async connect({ res, token, user, ip }) {
    if (this.#closed) { res.destroy(); return; }
    const view = {
      id: randomUUID(), res, token, user, ip, card: res.socket?.localAddress ?? '', step: 0, wished: new Map(), open: new Map(), waiting: new Map(),
      told: '', sent: 0, room: LEAST_ROOM, reached: Date.now(), probing: false, checked: Date.now(), skipped: 0,
    };
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.on('close', () => this.#leave(view));
    if (res.closed || res.destroyed) return;
    this.#views.set(view.id, view);
    this.#start();
    this.#tell(view, { type: 'hello', view: view.id, now: Date.now(), until: user.until ?? null });
    this.#tellCameras(view);
  }

  /**
   * What a window wants to show now, the most important first: [{id, turn}]. Everything else is closed. A new `turn`
   * opens a camera again from its last full picture. An older wish that comes late (`step`) counts no more.
   */
  async wish({ token, user, view: id, step, cameras }) {
    const view = this.#views.get(id);
    if (!view || view.token !== token) return null;
    if (!Number.isSafeInteger(step) || !Array.isArray(cameras) || cameras.length > MOST || cameras.some((c) => typeof c?.id !== 'string' || !Number.isSafeInteger(c.turn))) return false;
    if (step <= view.step) return { step: view.step };
    view.step = step;
    view.user = user;
    view.wished = new Map(cameras.map((c) => [c.id, c.turn]));
    this.#arrange(view);
    await this.#note(view);
    return { step };
  }

  /** Opens and closes until a window has what it wants, as far as it may and as there is room. */
  #arrange(view) {
    const known = new Map(this.#cameras(view.user).map((c) => [c.id, c]));
    for (const [id, o] of view.open) if (view.wished.get(id) !== o.turn || !known.has(id)) this.#close(view, id);
    for (const id of view.waiting.keys()) if (!view.wished.has(id) || !known.has(id)) view.waiting.delete(id);
    for (const [id, turn] of view.wished) {
      if (view.open.has(id)) continue;
      const camera = known.get(id);
      if (!camera) continue;
      const why = this.#limits.whyNot({ card: view.card, mbps: camera.mbps });
      if (why) {
        if (view.waiting.get(id) !== why) { view.waiting.set(id, why); this.#tell(view, { type: 'full', id, turn, why }); }
        continue;
      }
      view.waiting.delete(id);
      this.#open(view, camera, turn);
    }
  }

  #open(view, camera, turn) {
    view.open.set(camera.id, { turn, skipping: false, begun: false });
    this.#limits.opened({ card: view.card, mbps: camera.mbps });
    let f = this.#followers.get(camera.id);
    if (!f) {
      f = { id: camera.id, viewers: new Set(), end: null, delay: camera.pieces ? new PieceDelay(() => this.#newestEnd(camera.id)) : null };
      f.follower = new Follower({ log: this.#log, on: { begin: () => { for (const v of f.viewers) v.open.get(f.id).begun = false; }, piece: (part, what) => { for (const v of f.viewers) this.#pass(v, f, part, what); } } });
      this.#followers.set(camera.id, f);
      f.follower.follow(this.#folder(camera), camera.lastDataMs ?? 0);
    }
    clearTimeout(f.end);
    f.end = null;
    f.viewers.add(view);
    if (f.follower.stream === null || !f.follower.since.length) return;
    view.res.cork();
    this.#begin(view, f);
    for (const part of f.follower.since) this.#write(view, part);
    view.res.uncork();
  }

  /** Right before the first full picture that this viewer gets. */
  #begin(view, f) {
    const o = view.open.get(f.id);
    o.begun = true;
    o.skipping = false;
    const { stream, codec, sound } = f.follower;
    this.#tell(view, { type: 'open', id: f.id, turn: o.turn, stream, codec, sound, zero: this.#zero(f) });
  }

  /** When the time 0 of a stream was, or null when nobody knows. */
  #zero(f) { const z = f.delay ? f.delay.zero(f.follower) : f.follower.zero; return z === null ? null : Math.round(z); }

  #close(view, id) {
    view.open.delete(id);
    const f = this.#followers.get(id);
    f.viewers.delete(view);
    if (f.viewers.size || f.end) return;
    f.end = setTimeout(() => { f.follower.close(); this.#followers.delete(id); }, this.#timing.leaveMs);
  }

  #pass(view, f, part, { picture, key }) {
    const o = view.open.get(f.id);
    if (!o.begun) { if (!key || view.res.writableLength > view.room / 2) return; this.#begin(view, f); } else if (picture) {
      const waiting = view.res.writableLength;
      if (o.skipping) { if (!key || waiting > view.room / 2) return; o.skipping = false; } else if (waiting > view.room) { o.skipping = true; view.skipped += 1; return; }
    } else if (o.skipping) return;
    this.#write(view, part);
  }

  #write(view, part) { view.sent += part.length; view.res.write(part); }
  #tell(view, value) { if (!view.res.destroyed) view.res.write(news(value)); }

  #leave(view) {
    if (!this.#views.delete(view.id)) return;
    for (const id of [...view.open.keys()]) this.#close(view, id);
    if (!this.#views.size) this.#rest();
  }

  // --- what happens again and again, only while somebody watches

  #start() {
    if (this.#timer) return;
    this.#limits.start();
    this.#timer = setInterval(() => { const now = Date.now(); for (const f of this.#followers.values()) f.follower.tick(now); }, this.#timing.tickMs);
    this.#beats = setInterval(() => this.#beat(), this.#timing.beatMs);
  }

  #rest() {
    clearInterval(this.#timer);
    clearInterval(this.#beats);
    this.#timer = null;
    this.#beats = null;
    this.#limits.stop();
  }

  #beat() {
    const now = Date.now();
    const cameras = new Map(this.#report()?.cameras.map((c) => [c.id, c]) ?? []);
    for (const [id, f] of this.#followers) {
      f.follower.follow(this.#folder(cameras.get(id)), cameras.get(id)?.lastDataMs ?? 0);
      if (f.viewers.size) f.delay?.look(f.follower, now);
    }
    const worst = this.#limits.trouble() ? [...this.#views.values()].filter((v) => v.open.size).sort((a, b) => b.open.size - a.open.size)[0] : null;
    if (worst) this.#giveUp(worst);
    for (const view of this.#views.values()) {
      // Whoever sleeps or lost the network doesn't say goodbye. Then nothing that is written arrives.
      if (now - view.reached > this.#timing.deadMs) { this.#log.info({ user: view.user.username }, 'a live viewer is gone'); view.res.destroy(); continue; }
      if (now - view.checked >= this.#timing.checkMs) { view.checked = now; this.#check(view); }
      view.room = Math.max(LEAST_ROOM, view.sent / (this.#timing.beatMs / 1_000));
      view.sent = 0;
      this.#arrange(view);
      this.#tellCameras(view);
      const zeros = {};
      for (const id of view.open.keys()) { const f = this.#followers.get(id); if (f.follower.stream !== null) zeros[f.follower.stream] = this.#zero(f); }
      const beat = news({ type: 'beat', now, zeros, slow: view.skipped });
      view.skipped = 0;
      if (view.probing) continue;
      view.probing = true;
      view.res.write(beat, () => { view.probing = false; view.reached = Date.now(); });
    }
  }

  /** The computer is in trouble. The newest picture of whoever has the most open goes first. */
  #giveUp(view) {
    const [id] = [...view.open].at(-1);
    const { turn } = view.open.get(id);
    this.#close(view, id);
    view.waiting.set(id, 'busy');
    this.#tell(view, { type: 'full', id, turn, why: 'busy' });
  }

  async #check(view) {
    try {
      const user = await this.#session(view.token);
      if (!user?.permissions.includes('live.view')) { this.#tell(view, { type: 'signed-out', user: user !== null }); view.res.end(); this.#leave(view); return; }
      view.user = user;
    } catch (e) {
      this.#log.error(e, 'a live viewer could not be checked');
      view.res.end();
      this.#leave(view);
    }
  }

  // --- cameras

  #folder(camera) { return camera?.run && Date.now() - this.#report().at < this.#timing.oldMs ? path.join(this.#config.recorder.workDir, camera.slug, camera.run) : null; }
  #cameras(user) { return (this.#report()?.cameras ?? []).filter((c) => maySee(user.groups, c.groups)); }

  /** The cameras that this user may see, whenever something about them changed. */
  #tellCameras(view) {
    const r = this.#report();
    const now = Date.now();
    const fresh = r !== undefined && now - r.at < this.#timing.oldMs;
    const list = this.#cameras(view.user).map((c) => {
      const state = fresh ? c.state : 'unknown';
      // Since when, only while it matters. It is rounded, because it would change a little every time.
      const last = !fresh || c.lastDataMs === null || c.lastDataMs < 5_000 ? null : Math.round((r.at - c.lastDataMs) / 5_000) * 5_000;
      return { id: c.id, name: c.name, groups: view.user.groups === null ? c.groups : c.groups.filter((g) => view.user.groups.includes(g)), state, cause: fresh ? c.cause : null, last, pieces: c.pieces };
    });
    const text = JSON.stringify(list);
    if (text === view.told) return;
    view.told = text;
    this.#tell(view, { type: 'cameras', cameras: list });
  }

  /** One line in the audit log for what was opened, unless the same person opened it a moment ago. */
  async #note(view) {
    if (!this.#config.access.auditPlayback) return;
    const now = Date.now();
    for (const [k, at] of this.#noted) if (now - at > this.#timing.againMs) this.#noted.delete(k);
    const fresh = [...view.open.keys()].filter((id) => { const k = `${view.user.id} ${id}`; const known = this.#noted.has(k); this.#noted.set(k, now); return !known; });
    if (!fresh.length) return;
    const names = new Map(this.#cameras(view.user).map((c) => [c.id, c.name]));
    await this.#audit({ action: 'live', userId: view.user.id, username: view.user.username, ip: view.ip, detail: { cameras: fresh.map((id) => names.get(id)) } });
  }

  /** For the diagnostics screen, and for the tests that count. */
  status() {
    const views = [...this.#views.values()];
    return {
      viewers: views.length, pictures: views.reduce((n, v) => n + v.open.size, 0), waiting: views.reduce((n, v) => n + v.waiting.size, 0),
      cameras: this.#followers.size, files: [...this.#followers.values()].filter((f) => f.follower.reading).length, ...this.#limits.status(),
    };
  }

  stop() {
    this.#closed = true;
    for (const view of [...this.#views.values()]) { view.res.destroy(); this.#leave(view); }
    for (const f of this.#followers.values()) { clearTimeout(f.end); f.follower.close(); }
    this.#followers.clear();
    this.#rest();
  }
}
