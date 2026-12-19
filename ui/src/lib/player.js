import Hls from 'hls.js';
import workerUrl from 'hls.js/dist/hls.worker.js?url';

const ONE_RETRY = { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000 };
const idOf = (frag) => frag?.relurl?.match(/segment\/([0-9a-f]+)\.ts/)?.[1] ?? null;

/**
 * Plays the files of one search. Positions are moments in UTC, never seconds of the video:
 * gaps are left out of the video, so the two are different things.
 *
 * `on` gets: time(ms), state({playing, waiting, ended}), bad(id), lost(), back(), refused(status)
 */
export class Player {
  #video; #on; #hls = null; #segments = new Map(); #order = []; #query = ''; #skip = new Set();
  #rate = 1; #start = null; #timer = null; #retry = null; #bad = null; #closed = false;

  constructor(video, on) {
    this.#video = video; this.#on = on;
    for (const name of ['play', 'pause', 'waiting', 'playing', 'ended', 'seeking', 'seeked']) video.addEventListener(name, this.#changed);
    video.addEventListener('timeupdate', this.#tick);
    this.#timer = setInterval(this.#tick, 100);                  // timeupdate alone comes only four times a second
  }

  static supported() { return Hls.isSupported(); }

  /** H.265 depends on the browser, and often on the computer too. */
  static plays(codec) { return codec !== 'hevc' || (globalThis.ManagedMediaSource ?? globalThis.MediaSource)?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') === true; }

  #changed = () => {
    const v = this.#video;
    this.#on.state({ playing: !v.paused && !v.ended, waiting: !v.paused && !v.ended && v.readyState < 3, ended: v.ended });
  };

  #tick = () => {
    const at = this.position();
    if (at !== null) this.#on.time(at.ms, at.id);
    this.#pastBad();
  };

  /** `query` is the search as it goes into the address of the playlist. */
  load(segments, query, at, play = true) {
    this.#order = segments.filter((s) => s.kind === 'ok');
    this.#segments = new Map(this.#order.map((s) => [s.id, s]));
    this.#query = query;
    this.#skip.clear();
    this.#open(at, play);
  }

  /** There is nothing to play. */
  empty() {
    this.#hls?.destroy();
    this.#hls = null;
    clearTimeout(this.#retry);
    this.#order = [];
    this.#segments.clear();
    this.#bad = null;
  }

  #open(at, play) {
    this.#hls?.destroy();
    clearTimeout(this.#retry);
    this.#bad = null;
    this.#start = at;
    const hls = new Hls({
      workerPath: workerUrl, maxBufferLength: 60, backBufferLength: 60, autoStartLoad: false,
      fragLoadPolicy: { default: { maxTimeToFirstByteMs: 9_000, maxLoadTimeMs: 60_000, timeoutRetry: null, errorRetry: ONE_RETRY } },
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 9_000, maxLoadTimeMs: 20_000, timeoutRetry: null, errorRetry: null } },
    });
    this.#hls = hls;
    const v = this.#video;
    hls.on(Hls.Events.LEVEL_LOADED, () => {
      if (this.#hls !== hls || this.#start === null) return;
      const s = this.#secondsOf(this.#start) ?? 0;
      this.#start = null;
      this.#on.back();
      hls.startLoad(s);
      v.currentTime = s;
      v.playbackRate = this.#rate;
      if (play) this.play();
    });
    hls.on(Hls.Events.MANIFEST_PARSED, () => { hls.loadLevel = 0; hls.startLoad(0); });
    hls.on(Hls.Events.ERROR, (_, d) => { if (this.#hls === hls) this.#error(d, play); });
    hls.loadSource(`api/playlist.m3u8?${this.#query}${this.#skip.size ? `&skip=${[...this.#skip].join(',')}` : ''}`);
    hls.attachMedia(v);
  }

  #error(d, play) {
    if (!d.fatal) return;
    const status = d.response?.code ?? 0;
    if (status === 401 || (d.type === 'networkError' && !d.frag && status >= 400)) { this.#on.refused(status); return; }
    const id = idOf(d.frag);
    // Without any answer the server or the network is away. That says nothing about the file.
    if (d.type === 'networkError' && status === 0 && d.details !== 'fragLoadTimeOut') {
      const at = this.#start ?? this.position()?.ms ?? null;
      this.#on.lost();
      this.#retry = setTimeout(() => this.#open(at, play && !this.#video.paused), 3_000);
      return;
    }
    const bad = id ?? this.position()?.id;
    if (!bad) { this.#on.refused(status); return; }
    this.#skip.add(bad);
    this.#on.bad(bad);
    this.#bad = bad;
    this.#pastBad();
  }

  /** What was loaded before the bad file is still played. Then playback goes on after it. */
  #pastBad() {
    if (!this.#bad) return;
    const v = this.#video;
    let end = v.currentTime;
    for (let i = 0; i < v.buffered.length; i += 1) if (v.buffered.start(i) <= end + 0.3 && v.buffered.end(i) > end) end = v.buffered.end(i);
    const broken = v.error !== null;
    if (!broken && !v.seeking && end - v.currentTime > 0.4 * Math.max(1, v.playbackRate)) return;
    const next = this.#order.slice(this.#order.findIndex((s) => s.id === this.#bad) + 1).find((s) => !this.#skip.has(s.id));
    this.#bad = null;
    if (next) this.#open(next.start, !v.paused || broken);
    else { v.pause(); this.#on.state({ playing: false, waiting: false, ended: true }); }
  }

  #frags() { return this.#hls?.levels?.[0]?.details?.fragments ?? []; }

  /** The moment that is shown now: {ms, id} */
  position() {
    if (this.#start !== null) return null;
    const t = this.#video.currentTime;
    const frags = this.#frags();
    const f = frags.find((x) => t < x.start + x.duration) ?? frags.at(-1);
    const s = this.#segments.get(idOf(f));
    return s ? { ms: Math.min(s.end, s.start + Math.max(0, t - f.start) * 1000), id: s.id } : null;
  }

  #secondsOf(ms) {
    const s = this.#order.find((x) => !this.#skip.has(x.id) && ms < x.end) ?? this.#order.at(-1);
    const f = this.#frags().find((x) => idOf(x) === s?.id);
    return f ? f.start + Math.min(f.duration - 0.05, Math.max(0.01, (ms - s.start) / 1000)) : null;
  }

  seek(ms) {
    if (this.#start !== null) { this.#start = ms; return; }
    const s = this.#secondsOf(ms);
    if (s === null) return;
    if (this.#bad) { this.#open(ms, !this.#video.paused); return; }
    this.#video.currentTime = s;
    this.#tick();
  }

  async play() { try { await this.#video.play(); } catch { this.#changed(); } }   // the browser may want a click first
  pause() { this.#video.pause(); }
  toggle() { if (this.#video.paused) this.play(); else this.pause(); }
  rate(r) { this.#rate = r; this.#video.playbackRate = r; }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#timer);
    clearTimeout(this.#retry);
    this.#hls?.destroy();
  }
}
