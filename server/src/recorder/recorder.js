import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, statfs } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { ListFile } from '../shared/list-file.js';
import { isUrlType } from '../shared/camera-address.js';
import { Secrets } from '../shared/secrets.js';
import { AskError } from '../shared/worker.js';
import { writeAuthorities } from './authorities.js';
import { Camera } from './camera.js';
import { findFfmpeg } from './ffmpeg.js';
import { Gate } from './gate.js';
import { LineLog } from './line-log.js';
import { inPieces, limitOf } from './input.js';
import { parseSources } from './sources.js';
import { tryCamera } from './try.js';

const GB = 1e9;
const TIMING = { sourcesMs: 2_000, checkMs: 1_000, diskMs: 10_000, ffmpegMs: 30_000 };

/**
 * Records every camera in the camera file. Needs no database: the file and its last good copy are on this disk.
 * Emits 'file' for each finished file and 'status' about once a second.
 */
export class Recorder extends EventEmitter {
  #config; #log; #openLog; #timing; #cameraTiming; #freeBytes;
  #list; #wallClock; #clockLead = null; #renew = 0;
  #ffmpeg = null; #version = null; #types = null; #secrets; #authorities = null; #stopping = false;
  #paused = null;             // null until the disk was looked at; nothing starts before that
  #renewOf = new Map(); #past = new Map(); #trying = null;
  #cameras = new Map(); #logs = new Map(); #gate = new Gate(5, 1_500);
  #problems = new Set(); #timers = new Set();
  #work = Promise.resolve();

  /** `openLog(name)` gives {log, close} for the messages of one camera. */
  constructor({ config, log, openLog, timing = {}, cameraTiming = {}, freeBytes, wallClock = Date.now }) {
    super();
    this.#config = config; this.#log = log; this.#openLog = openLog;
    this.#timing = { ...TIMING, ...timing }; this.#cameraTiming = cameraTiming;
    this.#freeBytes = freeBytes ?? (async () => { const d = await statfs(config.recorder.workDir); return d.bavail * d.bsize; });
    this.#wallClock = wallClock;
    this.#secrets = new Secrets(config.dataDir);
    this.#list = new ListFile({
      dataDir: config.dataDir, name: 'sources', parse: parseSources, log,
      onChange: () => this.#reconcile(), onProblem: (name, on) => this.#problem(name, on),
    });
  }

  async start() {
    await this.#list.load();
    await this.#loadSecrets();
    try { this.#authorities = await writeAuthorities(this.#config.dataDir); } catch (e) { this.#log.error(e, 'the list of trusted certificates could not be written'); }
    this.#every(this.#timing.diskMs, () => this.#checkDisk());
    this.#every(this.#timing.ffmpegMs, () => this.#checkFfmpeg());
    this.#every(this.#timing.sourcesMs, async () => { if (await this.#loadSecrets()) this.#reconcile(); await this.#list.check(); });
    this.#every(this.#timing.checkMs, async () => {
      const now = Date.now();
      this.#checkClock();
      await Promise.all([...this.#cameras.values()].map((c) => c.camera.check(now)));
      this.#remember(now);
      this.emit('status', this.status());
    });
  }

  interrupted() {
    this.#stopping = true;
    for (const { camera } of this.#cameras.values()) camera.interrupted();
  }

  async stop() {
    this.#stopping = true;
    this.#trying?.abort();
    for (const t of this.#timers) clearTimeout(t);
    await this.#reconcile();
    for (const { lines, close } of this.#logs.values()) { lines.close(); close(); }
  }

  status() {
    const now = Date.now();
    return {
      problems: [...this.#problems],
      cameras: this.#list.items.map((s) => {
        const entry = this.#cameras.get(s.id);
        const who = { id: s.id, groups: s.groups };
        if (entry) return { ...who, ...entry.camera.status(now) };
        const state = !s.enabled ? 'off' : this.#paused ? 'paused' : 'unknown';
        return { ...who, slug: s.slug, name: s.name, pid: null, writingSinceMs: null, state, cause: state === 'paused' ? 'disk-full' : null, fps: null, mbps: null, lastDataMs: null, restarts: 0, nextTryMs: null, run: null, pieces: inPieces(s) };
      }),
    };
  }

  async #loadSecrets() {
    try {
      const changed = await this.#secrets.load();
      if (changed && this.#secrets.damaged) this.#log.error('some camera passwords can not be read, they must be entered again');
      this.#problem('secrets-damaged', this.#secrets.damaged);
      return changed;
    } catch (e) {
      if (!this.#problems.has('secrets-damaged')) this.#log.error(e, 'the camera passwords can not be read');
      this.#problem('secrets-damaged', true);
      return false;
    }
  }

  /** Starts one camera again, and leaves the others alone. */
  async restart(id) {
    if (!this.#cameras.has(id)) throw new AskError('not-recording');
    this.#renewOf.set(id, (this.#renewOf.get(id) ?? 0) + 1);
    this.#reconcile();                                           // a silent camera takes a few seconds to stop, nobody waits for it
  }

  /** Looks for a few seconds at what a camera sends. A second receiver could disturb one that is being recorded. */
  async try(source, secret) {
    const place = (s) => (isUrlType(s.protocol) ? (s.secretEnd ? s.id : s.url) : `${s.address}:${s.port}`);
    const [known, entry] = [...this.#cameras].find(([, c]) => place(c.source) === place(source)) ?? [];
    if (entry) {
      const { state, cause, fps, mbps, lastDataMs } = entry.camera.status(Date.now());
      const ok = lastDataMs !== null && lastDataMs < limitOf(source) * 1000;
      // A camera that is asked may be asked once more, when it does not work now or its password is a new one.
      const same = ok && JSON.stringify(secret ?? null) === JSON.stringify(this.#secrets.get(known));
      if (!isUrlType(source.protocol) || same) return { known, ok, state, cause, fps, mbps };
    }
    if (!this.#ffmpeg) throw new AskError('ffmpeg-missing');
    if (!this.#types.includes(source.protocol)) return { ok: false, cause: 'type-missing' };
    if (this.#trying) throw new AskError('busy');
    this.#trying = new AbortController();
    try { return await tryCamera(this.#ffmpeg, source, { secret, authorities: this.#authorities, signal: this.#trying.signal }); } finally { this.#trying = null; }
  }

  versions() { return { ffmpeg: this.#version }; }

  /** The last events of a camera, and its data rate for each minute of the last hour. */
  past(id) {
    const { events = [], minutes = [] } = this.#past.get(id) ?? {};
    return { events: events.toReversed(), minutes };
  }

  #pastOf(id) {
    if (!this.#past.has(id)) this.#past.set(id, { events: [], minutes: [], at: 0, sum: 0, n: 0 });
    return this.#past.get(id);
  }

  #note(id, what, more) {
    const { events } = this.#pastOf(id);
    events.push({ at: Date.now(), what, ...more });
    if (events.length > 50) events.shift();
  }

  #remember(now) {
    const minute = Math.floor(now / 60_000) * 60_000;
    for (const [id, { camera }] of this.#cameras) {
      const p = this.#pastOf(id);
      if (p.at !== minute) {
        if (p.at) p.minutes.push({ at: p.at, mbps: p.n ? p.sum / p.n : null });
        while (p.minutes.length && p.minutes[0].at < minute - 3_600_000) p.minutes.shift();
        Object.assign(p, { at: minute, sum: 0, n: 0 });
      }
      const { mbps } = camera.status(now);
      if (mbps !== null) { p.sum += mbps; p.n += 1; }
    }
    for (const id of this.#past.keys()) if (!this.#list.items.some((s) => s.id === id)) this.#past.delete(id);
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
      const { file, version, types } = await findFfmpeg(this.#config.recorder.ffmpegDir);
      this.#ffmpeg = file;
      this.#version = version;
      this.#types = types;
      this.#log.info({ file, version, types }, 'FFmpeg found');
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

  /** Changes when the password of this camera changes, without being the password. */
  #printOf(id) { const s = this.#secrets.get(id); return s ? createHash('sha256').update(JSON.stringify(s)).digest('hex') : ''; }

  async #match() {
    const wanted = new Map(this.#ffmpeg && this.#paused === false && !this.#stopping
      ? this.#list.items.filter((s) => s.enabled).map((s) => [s.id, s]) : []);
    // Where the files go afterwards, and who may see them, does not matter for the recording.
    const key = (s) => `${this.#renew} ${this.#renewOf.get(s?.id) ?? 0} ${this.#printOf(s?.id)} ${JSON.stringify(s && { ...s, location: undefined, groups: undefined, legacyIds: undefined })}`;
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
    const camera = new Camera({ source, secret: this.#secrets.get(id), authorities: this.#authorities, types: this.#types, ffmpeg: this.#ffmpeg, workDir: this.#config.recorder.workDir, gate: this.#gate, log, lines, timing: this.#cameraTiming });
    camera.on('file', (f) => this.emit('file', f));
    camera.on('event', (what, more) => this.#note(id, what, more));
    this.#cameras.set(id, { key, camera, source });
    if (!this.#stopping) camera.start();
  }
}
