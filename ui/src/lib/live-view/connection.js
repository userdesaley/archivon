import { ApiError, post } from '../api.js';

const HEAD = 17;                                                  // kind, number of the stream, length, time: see frames.js of the server
const VIDEO = 1;
const SILENT_MS = 6_000;
const text = new TextDecoder();

/**
 * One connection for all pictures of this window. It comes back by itself, not in all windows in the same second.
 * `on` gets: news(value), video(stream, time, bytes), lost(), signedOut()
 */
export class LiveConnection {
  #on; #gone = null; #view = null; #step = 0; #wished = []; #tries = 0; #retry = null; #silence = null; #closed = false; #sending = false; #sent = ''; #ahead = [];

  constructor(on) { this.#on = on; this.#open(); }

  /** The time of the server. The clock of this computer may be wrong. */
  now() { return Date.now() + (this.#ahead.length ? Math.max(...this.#ahead) : 0); }

  /** What this window wants to show, the most important first: [{id, turn}]. Only the last wish counts. */
  wish(cameras) { this.#wished = cameras; this.#send(); }

  close() {
    this.#closed = true;
    clearTimeout(this.#retry);
    clearTimeout(this.#silence);
    this.#gone?.abort();
  }

  async #open() {
    const gone = new AbortController();
    this.#gone = gone;
    this.#view = null;
    this.#sent = '';
    this.#alive();
    try {
      const res = await fetch('api/live/stream', { signal: gone.signal, cache: 'no-store' });
      if (!res.ok) { if ([401, 403].includes(res.status)) { this.#end(); return; } throw new Error(`${res.status}`); }
      const reader = res.body.getReader();
      let rest = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done || this.#closed) break;
        this.#alive();
        rest = this.#read(rest.length ? join(rest, value) : value);
      }
    } catch { /* it is opened again below */ }
    if (this.#gone === gone) this.#again();
  }

  /** Takes all complete parts out of `b` and returns what is left. */
  #read(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 0;
    while (b.length - o >= HEAD) {
      const end = o + HEAD + v.getUint32(o + 5);
      if (b.length < end) break;
      const content = b.slice(o + HEAD, end);
      if (b[o] === VIDEO) this.#on.video(v.getUint32(o + 1), v.getFloat64(o + 9), content); else this.#hear(JSON.parse(text.decode(content)));
      o = end;
    }
    return o ? b.slice(o) : b;
  }

  #hear(news) {
    if (news.now) this.#ahead = [...this.#ahead, news.now - Date.now()].slice(-30);
    if (news.type === 'signed-out') { this.#end(); return; }
    if (news.type === 'hello') { this.#view = news.view; this.#tries = 0; this.#send(); }
    this.#on.news(news);
  }

  #alive() { clearTimeout(this.#silence); this.#silence = setTimeout(() => this.#gone.abort(), SILENT_MS); }
  #end() { this.close(); this.#on.signedOut(); }

  #again() {
    if (this.#closed) return;
    clearTimeout(this.#silence);
    this.#view = null;
    this.#on.lost();
    this.#tries += 1;
    this.#retry = setTimeout(() => this.#open(), Math.min(15_000, 1_000 * 2 ** this.#tries) * (0.3 + Math.random() * 0.7));
  }

  async #send() {
    if (this.#sending) return;
    this.#sending = true;
    while (this.#view && !this.#closed && JSON.stringify(this.#wished) !== this.#sent) {
      const [view, cameras] = [this.#view, this.#wished];
      try {
        await post('api/live/cameras', { view, step: this.#step += 1, cameras });
        if (view === this.#view) this.#sent = JSON.stringify(cameras);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) { this.#end(); break; }
        if (view === this.#view) { this.#view = null; this.#gone.abort(); }
      }
    }
    this.#sending = false;
  }
}

function join(a, b) { const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }
