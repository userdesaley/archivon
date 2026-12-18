import { EventEmitter } from 'node:events';
import { mkdir, readFile, rename, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Camera } from './camera.js';
import { findFfmpeg } from './ffmpeg.js';
import { Gate } from './gate.js';
import { LineLog } from './line-log.js';
import { parseSources, SourcesError } from './sources.js';

const GB = 1e9;
const TIMING = { sourcesMs: 2_000, checkMs: 1_000, diskMs: 10_000, ffmpegMs: 30_000 };

/**
 * Records every camera in the camera file. Needs no database: the file and its last good copy are on this disk.
 * Emits 'file' for each finished file and 'status' about once a second.
 */
export class Recorder extends EventEmitter {
  #config; #log; #openLog; #timing; #cameraTiming; #freeBytes;
  #file; #lastGood; #wallClock; #clockLead = null; #renew = 0;
  #sources = []; #ffmpeg = null; #stopping = false;
  #paused = null;             // null until the disk was looked at; nothing starts before that
  #cameras = new Map(); #logs = new Map(); #gate = new Gate(5, 1_500);
  #problems = new Set(); #timers = new Set(); #seenText = null; #reportedText = null;
  #work = Promise.resolve();

  /** `openLog(name)` gives {log, close} for the messages of one camera. */
  constructor({ config, log, openLog, timing = {}, cameraTiming = {}, freeBytes, wallClock = Date.now }) {
    super();
    this.#config = config; this.#log = log; this.#openLog = openLog;
    this.#timing = { ...TIMING, ...timing }; this.#cameraTiming = cameraTiming;
    this.#freeBytes = freeBytes ?? (async () => { const d = await statfs(config.recorder.workDir); return d.bavail * d.bsize; });
    this.#wallClock = wallClock;
    this.#file = path.join(config.dataDir, 'sources.json');
    this.#lastGood = path.join(config.dataDir, 'state', 'sources.last-good.json');
  }

  async start() {
    await mkdir(path.dirname(this.#lastGood), { recursive: true });
    await this.#loadLastGood();
    this.#every(this.#timing.diskMs, () => this.#checkDisk());
    this.#every(this.#timing.ffmpegMs, () => this.#checkFfmpeg());
    this.#every(this.#timing.sourcesMs, () => this.#checkSources());
    this.#every(this.#timing.checkMs, async () => {
      const now = Date.now();
      this.#checkClock();
      await Promise.all([...this.#cameras.values()].map((c) => c.camera.check(now)));
      this.emit('status', this.status());
    });
  }

  interrupted() {
    this.#stopping = true;
    for (const { camera } of this.#cameras.values()) camera.interrupted();
  }

  async stop() {
    this.#stopping = true;
    for (const t of this.#timers) clearTimeout(t);
    await this.#reconcile();
    for (const { lines, close } of this.#logs.values()) { lines.close(); close(); }
  }

  status() {
    const now = Date.now();
    return {
      problems: [...this.#problems],
      cameras: this.#sources.map((s) => {
        const entry = this.#cameras.get(s.id);
        if (entry) return entry.camera.status(now);
        const state = !s.enabled ? 'off' : this.#paused ? 'paused' : 'unknown';
        return { slug: s.slug, name: s.name, pid: null, state, cause: state === 'paused' ? 'disk-full' : null, fps: null, mbps: null, lastDataMs: null, restarts: 0, nextTryMs: null };
      }),
    };
  }

  /** Runs `job` now and again `ms` after each time it ended. */
  #every(ms, job) {
    let timer;
    const run = async () => {
      this.#timers.delete(timer);
      if (this.#stopping) return;
      try { await job(); } catch (e) { this.#log.error(e, 'a regular check failed'); }
      if (this.#stopping) return;
      timer = setTimeout(run, ms);
      this.#timers.add(timer);
    };
    run();
  }

  #problem(name, on) {
    if (on) this.#problems.add(name); else this.#problems.delete(name);
  }

  async #loadLastGood() {
    try {
      this.#sources = parseSources(await readFile(this.#lastGood, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') this.#log.warn(e, 'the saved camera list could not be read');
    }
  }

  async #checkSources() {
    let text = null;
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    if (text === null) {
      // A lost file must not stop cameras that are recording.
      this.#problem('sources-missing', this.#sources.length > 0);
      this.#seenText = null;
      this.#reportedText = null;
      return;
    }
    this.#problem('sources-missing', false);
    if (text === this.#reportedText) return;
    try {
      const list = parseSources(text, this.#sources);
      this.#reportedText = text;
      this.#problem('sources-invalid', false);
      if (JSON.stringify(list) === JSON.stringify(this.#sources)) return;
      this.#sources = list;
      this.#log.info({ cameras: list.length }, 'camera list read');
      this.#reconcile();                                         // first, so that a full disk can't stop new cameras
      await writeFile(`${this.#lastGood}.new`, JSON.stringify(list, null, 2));
      await rename(`${this.#lastGood}.new`, this.#lastGood);
    } catch (e) {
      if (!(e instanceof SourcesError)) throw e;
      // An editor may be in the middle of saving, so a mistake counts only when it is still there next time.
      if (text !== this.#seenText) { this.#seenText = text; return; }
      this.#reportedText = text;
      this.#problem('sources-invalid', true);
      this.#log.error({ mistakes: e.lines }, 'the camera file has a mistake, the last good list stays in use');
    }
  }

  /**
   * File names come from the clock. When it is set back, FFmpeg would use names again and overwrite recordings,
   * so every camera starts again in a new folder.
   */
  #checkClock() {
    const lead = this.#wallClock() - performance.now();
    if (this.#clockLead !== null && lead < this.#clockLead - 5_000) {
      this.#log.warn({ seconds: Math.round((this.#clockLead - lead) / 1000) }, 'the clock was set back, all cameras start again');
      this.#renew += 1;
      this.#reconcile();
    }
    this.#clockLead = lead;
  }

  async #checkFfmpeg() {
    if (this.#ffmpeg) return;
    try {
      const { file, version } = await findFfmpeg(this.#config.recorder.ffmpegDir);
      this.#ffmpeg = file;
      this.#log.info({ file, version }, 'FFmpeg found');
      this.#problem('ffmpeg-missing', false);
      this.#reconcile();
    } catch (e) {
      if (!this.#problems.has('ffmpeg-missing')) this.#log.error(e, 'FFmpeg can not be used');
      this.#problem('ffmpeg-missing', true);
    }
  }

  async #checkDisk() {
    const { workDir, minFreeGb } = this.#config.recorder;
    let free;
    try {
      await mkdir(workDir, { recursive: true });
      free = await this.#freeBytes();
    } catch (e) {
      if (!this.#problems.has('work-folder')) this.#log.error(e, 'the working folder can not be used');
      this.#problem('work-folder', true);
      return;
    }
    this.#problem('work-folder', false);
    // One more gigabyte is needed to continue, so recording does not switch on and off at the limit.
    const paused = free < (minFreeGb + (this.#paused ? 1 : 0)) * GB;
    if (paused === this.#paused) return;
    const first = this.#paused === null;
    this.#paused = paused;
    this.#problem('disk-full', paused);
    if (paused) this.#log.error({ freeGb: Math.round(free / GB), minFreeGb }, 'the disk is nearly full, recording pauses');
    else if (!first) this.#log.info({ freeGb: Math.round(free / GB) }, 'there is space again, recording continues');
    this.#reconcile();
  }

  /** Makes the running cameras match the list. Runs one at a time, always for the newest list. */
  #reconcile() {
    this.#work = this.#work.then(() => this.#match()).catch((e) => this.#log.error(e, 'the cameras could not be updated'));
    return this.#work;
  }

  async #match() {
    const wanted = new Map(this.#ffmpeg && this.#paused === false && !this.#stopping
      ? this.#sources.filter((s) => s.enabled).map((s) => [s.id, s]) : []);
    const key = (s) => `${this.#renew} ${JSON.stringify(s)}`;
    const gone = [...this.#cameras].filter(([id, c]) => c.key !== key(wanted.get(id)));
    // All old ones end first, because a new one may need the port of an old one.
    await Promise.all(gone.map(([, c]) => c.camera.stop()));
    for (const [id] of gone) this.#cameras.delete(id);
    if (this.#stopping) return;
    for (const [id, source] of wanted) if (!this.#cameras.has(id)) await this.#add(id, source, key(source));
  }

  async #add(id, source, key) {
    if (!this.#logs.has(source.slug)) {
      const { log, close } = await this.#openLog(`source-${source.slug}`);
      this.#logs.set(source.slug, { log, close, lines: new LineLog(log) });
    }
    const { log, lines } = this.#logs.get(source.slug);
    const camera = new Camera({ source, ffmpeg: this.#ffmpeg, workDir: this.#config.recorder.workDir, gate: this.#gate, log, lines, timing: this.#cameraTiming });
    camera.on('file', (f) => this.emit('file', f));
    this.#cameras.set(id, { key, camera });
    if (!this.#stopping) camera.start();
  }
}
