import mpegts from 'mpegts.js';

mpegts.LoggingControl.enableAll = false;

const MOST_BEHIND = 0.9;                                          // seconds, on top of what is needed. More than that is skipped
const LEAST = 0.3;
const PART_MS = 30_000;

/** Gives mpegts.js the parts of one camera, which all come through one connection. */
const loaderFor = (feed) => class extends mpegts.BaseLoader {
  constructor() { super('archivon'); this.taken = 0; }
  open() { this._status = mpegts.LoaderStatus?.kBuffering ?? 2; feed.loader = this; for (const b of feed.queue.splice(0)) this.take(b); }
  take(bytes) { const at = this.taken; this.taken += bytes.length; this._onDataArrival?.(bytes.buffer, at, this.taken); }
  abort() { this._status = 4; if (feed.loader === this) feed.loader = null; }
  destroy() { this.abort(); super.destroy(); }
};

/** Shows one camera in one <video>. */
export class LivePlayer {
  #video; #failed; #player = null; #feed = null; #zero = null; #time = 0; #pieces = false; #ends = []; #position = -1; #movedAt = 0;

  /** `failed()` is called when the browser can't go on with this stream. */
  constructor(video, failed) { this.#video = video; this.#failed = failed; }

  get on() { return this.#player !== null; }

  /** A new stream begins with the next part. */
  start({ codec, sound, zero }, { pieces, now }) {
    this.stop();
    this.#zero = zero;
    this.#pieces = pieces;
    this.#ends = [];
    this.#position = -1;
    this.#movedAt = now;
    const feed = { loader: null, queue: [] };
    this.#feed = feed;
    const player = mpegts.createPlayer({ type: 'mpegts', isLive: true, hasAudio: sound, hasVideo: true, url: 'archivon' }, {
      enableWorker: false, enableStashBuffer: false, customLoader: loaderFor(feed), liveBufferLatencyChasing: false,
      autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 20, autoCleanupMinBackwardDuration: 8,
    });
    this.#player = player;
    this.codec = codec;
    player.on(mpegts.Events.ERROR, () => { if (this.#player === player) this.#failed(); });
    player.attachMediaElement(this.#video);
    player.load();
    this.#play();
  }

  #play() { this.#video.play()?.catch(() => {}); }

  zeroIs(zero) { this.#zero = zero; }

  take(time, bytes) {
    this.#time = time;
    if (this.#feed.loader) this.#feed.loader.take(bytes); else this.#feed.queue.push(bytes);
  }

  /**
   * Keeps the picture near the present, and says how it is: {shown, stoppedMs, late, at}. `now`: the time of the server.
   * late: how old the picture is in ms, or null when nobody knows.
   */
  look(now) {
    const v = this.#video;
    const { buffered } = v;
    if (!this.#player || !buffered.length) return { shown: false, stoppedMs: now - this.#movedAt, late: null, at: null };
    const [first, end] = [buffered.start(buffered.length - 1), buffered.end(buffered.length - 1)];
    const need = Math.min(this.#unsteady(now, end), this.#pieces ? 60 : 1) + LEAST;
    if (v.currentTime < first || end - v.currentTime > need + MOST_BEHIND) v.currentTime = Math.max(first, end - need);
    if (v.paused) this.#play();
    if (v.currentTime !== this.#position) { this.#position = v.currentTime; this.#movedAt = now; }
    const at = this.#zero === null ? null : this.#zero + this.#time / 90 - (end - v.currentTime) * 1_000;
    return { shown: v.readyState >= 2, stoppedMs: now - this.#movedAt, late: at === null ? null : now - at, at };
  }

  /** After a time in the background nothing moved, and that is no fault. */
  rested(now) { this.#movedAt = now; }

  /** How irregularly the pictures come, in seconds. A camera that sends pieces of 6 seconds needs that much in store. */
  #unsteady(now, end) {
    const age = now / 1_000 - end;
    const part = Math.floor(now / PART_MS);
    const last = this.#ends.at(-1);
    if (last?.part === part) { last.least = Math.min(last.least, age); last.most = Math.max(last.most, age); } else this.#ends = [...this.#ends, { part, least: age, most: age }].slice(-2);
    return Math.max(...this.#ends.map((e) => e.most)) - Math.min(...this.#ends.map((e) => e.least));
  }

  stop() {
    if (!this.#player) return;
    const player = this.#player;
    this.#player = null;
    this.#feed.queue = [];
    player.destroy();
    // Without this the browser keeps the last picture and its decoder.
    this.#video.removeAttribute('src');
    this.#video.load();
  }
}
