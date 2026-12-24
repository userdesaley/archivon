import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, rmdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isUrlType } from '../shared/camera-address.js';
import { buildArgs, causeOf } from './ffmpeg.js';
import { Health, IN_PIECES } from './health.js';
import { feedFor, folderFor, inPieces, limitOf, ownAddress, secretFits, secretWords } from './input.js';

export const CAMERA_TIMING = {
  segmentS: 60,
  retryMs: [2_000, 5_000, 10_000, 30_000, 60_000],
  slowRetryMs: 30_000,        // when a person must change something first
  // Many cameras lock themselves after several wrong passwords, so that one waits longest.
  causeMs: { login: 5 * 60_000, codec: 5 * 60_000, 'camera-full': 60_000, 'not-found': 60_000, certificate: 60_000 },
  goodRunMs: 5 * 60_000,      // after this the waits start again from the first
  studyS: [5, 15, 30],        // how long FFmpeg looks for a keyframe; the next value is used when it found none
  stopExtraMs: 3_000,         // on top of the time limit, before FFmpeg is ended by force
};
const NEEDS_A_PERSON = new Set(['port-in-use', 'network-card', 'no-video', 'disk-full', 'work-folder', 'login', 'camera-full', 'not-found', 'certificate', 'codec', 'password-missing', 'type-missing']);
const SEGMENT = /^(\d{8}T\d{6}\.ts),([\d.]+),([\d.]+)$/;

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:.]/g, '');
export const hasAddress = (a) => a.startsWith('127.') || Object.values(os.networkInterfaces()).flat().some((i) => i.address === a);

/**
 * Keeps one camera recording: starts FFmpeg, follows its reports, and tries again after every failure.
 * Emits 'file' for each finished file: {sourceId, slug, file, startMs, endMs, cutOff},
 * and 'event' for what a person may want to know: (what, {cause, waitMs}).
 */
export class Camera extends EventEmitter {
  #source; #ffmpeg; #workDir; #gate; #log; #lines; #timing;
  #secret; #authorities; #types; #asked; #pieces; #health;
  #wanted = false; #launching = null; #run = null; #retry = null;
  #failures = 0; #restarts = 0; #study = 0; #cause = null; #nextTryAt = null;
  #speed = { at: 0, frames: 0, fps: null }; #size = { file: null, at: 0, bytes: 0, mbps: null };

  /** `secret` is the password of this camera, or null. `authorities`: the file of trusted certificates. `types`: what this FFmpeg can receive. */
  constructor({ source, secret = null, authorities, types, ffmpeg, workDir, gate, log, lines, timing }) {
    super();
    this.#secret = secret; this.#authorities = authorities; this.#types = types;
    this.#asked = isUrlType(source.protocol); this.#pieces = inPieces(source);
    this.#health = new Health(Date.now(), this.#pieces ? IN_PIECES : undefined);
    this.#source = source; this.#ffmpeg = ffmpeg; this.#workDir = workDir; this.#gate = gate;
    this.#log = log; this.#lines = lines; this.#timing = { ...CAMERA_TIMING, ...timing };
  }

  start() {
    this.#wanted = true;
    this.#launching = this.#launch();
  }

  /** The console sent Ctrl+C. FFmpeg received it too, so from now on its ending is part of stopping. */
  interrupted() {
    this.#wanted = false;
    if (this.#run) this.#run.askedAt ??= Date.now();
  }

  async stop() {
    this.#wanted = false;
    clearTimeout(this.#retry);
    this.#nextTryAt = null;
    await this.#launching;
    const run = this.#run;
    if (!run) return;
    run.askedAt ??= Date.now();
    run.child.stdin.write('q');
    // While a camera is silent, FFmpeg reacts only when its own time limit ends.
    const limit = setTimeout(() => {
      this.#log.warn('FFmpeg did not stop in time, ending it');
      run.child.kill('SIGKILL');
    }, limitOf(this.#source) * 1000 + this.#timing.stopExtraMs);
    await run.done;
    clearTimeout(limit);
  }

  status(now) {
    const { lastData } = this.#health;
    const working = this.#run?.frames > 0;
    return {
      slug: this.#source.slug,
      name: this.#source.name,
      pid: this.#run?.child.pid ?? null,
      state: this.#health.state(now),
      cause: this.#cause,
      fps: working ? this.#speed.fps : null,
      mbps: working ? this.#size.mbps : null,
      lastDataMs: lastData === null ? null : now - lastData,
      restarts: this.#restarts,
      writingSinceMs: working ? this.#writingSince(this.#run) : null,
      nextTryMs: this.#nextTryAt === null ? null : Math.max(0, this.#nextTryAt - now),
      // For live view: the folder that is being written now, and whether pictures come several seconds at once.
      run: this.#run && path.basename(this.#run.dir), pieces: this.#pieces,
    };
  }

  /** When the file began that is being written now. */
  #writingSince(run) {
    if (run.offset !== null) return Math.round(run.offset + run.closedEndS * 1000);
    return Math.round(run.lastAdvance - Math.max(0, (run.last?.outS ?? 0) - this.#firstPictureS(run)) * 1000);
  }

  /** Called about once a second. */
  async check(now) {
    const run = this.#run;
    if (!run) return;
    if (now - this.#speed.at >= (this.#pieces ? 20_000 : 5_000)) {
      const ms = now - this.#speed.at;
      this.#speed = { at: now, frames: run.frames, fps: this.#speed.frames ? ((run.frames - this.#speed.frames) * 1000) / ms : null };
      await this.#measureSize(run, now);
    }
    const limitS = limitOf(this.#source);
    const since = run.lastAdvance ?? run.startedAt + run.studyS * 1000;
    if (run.askedAt === null && !run.killed && now - since > limitS * 2000 + 2_000) {
      run.killed = true;
      this.#log.error({ silentMs: now - since }, 'FFmpeg is frozen, ending it');
      run.child.kill('SIGKILL');
    }
  }

  async #measureSize(run, now) {
    try {
      this.#size.file ??= (await readdir(run.dir)).filter((f) => f.endsWith('.ts')).sort().at(-1) ?? null;
      const { file } = this.#size;
      if (!file) return;
      const { size } = await stat(path.join(run.dir, file));
      const last = this.#size;
      if (file !== last.file) return;                            // a new file began while we were looking
      const mbps = last.at && size >= last.bytes ? ((size - last.bytes) * 8) / 1000 / (now - last.at) : last.mbps;
      this.#size = { file, at: now, bytes: size, mbps };
    } catch { /* the folder may be gone already; the number is only shown */ }
  }

  async #launch() {
    const leave = await this.#gate.enter();
    try {
      if (!this.#wanted) return;
      if (this.#types && !this.#types.includes(this.#source.protocol)) { this.#log.error({ type: this.#source.protocol }, 'this FFmpeg can not receive this type'); this.#failed('type-missing', false); return; }
      if (this.#asked && !secretFits(this.#source, this.#secret)) { this.#log.error('the password of this camera is missing'); this.#failed('password-missing', false); return; }
      const own = ownAddress(this.#source);
      if (own && !hasAddress(own)) {
        this.#log.error({ networkCard: own }, 'this computer has no network card with this address');
        this.#failed('network-card', false);
        return;
      }
      const startedAt = Date.now();
      const dir = path.join(this.#workDir, this.#source.slug, stamp(startedAt));
      try {
        await mkdir(dir, { recursive: true });
      } catch (e) {
        this.#log.error(e, 'the folder for the recording could not be made');
        this.#failed(e.code === 'ENOSPC' ? 'disk-full' : 'work-folder', false);
        return;
      }
      if (this.#wanted) this.#spawn(dir, startedAt, leave);
      else await rmdir(dir);
    } catch (e) {
      this.#log.error(e, 'FFmpeg could not be started');
      this.#failed(null, false);
    } finally {
      if (!this.#run) leave();
    }
  }

  #spawn(dir, startedAt, leave) {
    const { segmentS, studyS } = this.#timing;
    const run = {
      dir, startedAt, leave, studyS: studyS[this.#study], askedAt: null, killed: false,
      frames: 0, firstDataAt: null, lastAdvance: null, first: null, last: null,
      closed: new Set(), closedEndS: 0, offset: null, earliest: Infinity, rest: '', report: {},
    };
    this.#lines.forget();
    this.#lines.hide = secretWords(this.#source, this.#secret);
    // Hidden and not detached: FFmpeg ends together with the recorder, so nothing can record unseen.
    run.child = spawn(this.#ffmpeg, buildArgs(this.#source, { runDir: dir, segmentS, studyS: run.studyS }), {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', ...(this.#asked ? ['pipe'] : [])], cwd: folderFor(this.#source, this.#authorities), env: { ...process.env, TZ: 'UTC' },
    });
    if (this.#asked) {
      run.child.stdio[3].on('error', () => {});                  // it may end at once
      run.child.stdio[3].end(feedFor(this.#source, this.#secret, { studyS: run.studyS, authorities: this.#authorities }));
    }
    this.#run = run;
    this.#speed = { at: 0, frames: 0, fps: null };
    this.#size = { file: null, at: 0, bytes: 0, mbps: null };
    run.child.stdin.on('error', () => {});                       // it may end while we write
    run.child.stdout.setEncoding('utf8').on('data', (d) => this.#output(run, d));
    run.child.stderr.setEncoding('utf8').on('data', (d) => {
      this.#lines.write(d);
      // FFmpeg complains about a wrong kind of video, and would then record it all the same.
      if (this.#asked && run.frames === 0 && !run.killed && causeOf(this.#lines.tail(), { answers: true }) === 'codec') { run.killed = true; run.child.kill('SIGKILL'); }
    });
    run.done = new Promise((resolve) => {
      let over = false;
      const end = async (why) => {
        if (over) return;
        over = true;
        await this.#ended(run, why);
        resolve();
      };
      run.child.on('error', (e) => { if (run.child.pid === undefined) end(`could not start: ${e.code}`); });
      run.child.on('close', (code, signal) => end(signal ?? `code ${code}`));
    });
  }

  #output(run, chunk) {
    const lines = (run.rest + chunk).split(/\r?\n/);
    run.rest = lines.pop();
    const now = Date.now();
    for (const line of lines) {
      const file = line.match(SEGMENT);
      if (file) {
        this.#finished(run, file[1], Number(file[2]), Number(file[3]), now);
        continue;
      }
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq);
      if (key !== 'progress') { run.report[key] = line.slice(eq + 1).trim(); continue; }
      this.#progress(run, Number(run.report.frame) || 0, Number(run.report.out_time_us) / 1e6, now);
      run.report = {};
    }
  }

  #progress(run, frame, outS, now) {
    if (frame <= run.frames) return;
    this.#health.data(now, frame - run.frames);
    run.frames = frame;
    run.lastAdvance = now;
    if (run.firstDataAt === null) {
      run.firstDataAt = now;
      this.#cause = null;
      run.leave();
      this.#lines.joining = false;
      this.#log.info('recording');
      this.emit('event', 'recording', {});
    }
    if (now - run.firstDataAt >= this.#timing.goodRunMs) this.#failures = 0;
    // Pieces come late and all at once. The newest picture of a piece is the one that tells the delay best.
    if (this.#pieces && Number.isFinite(outS) && outS > 0) run.earliest = Math.min(run.earliest, now - outS * 1000);
    if (Number.isFinite(outS)) { run.last = { frame, outS }; run.first ??= run.last; }
  }

  /**
   * FFmpeg's clock for a run starts when the stream does, but pictures before the first keyframe are dropped.
   * The first picture that was kept is found by counting back from a later report.
   */
  #firstPictureS(run) {
    const { first, last } = run;
    if (!first || last.frame === first.frame) return 0;
    return Math.max(0, first.outS - (first.frame * (last.outS - first.outS)) / (last.frame - first.frame));
  }

  #finished(run, name, startS, endS, now) {
    const from = run.closed.size ? startS : this.#firstPictureS(run);
    run.closed.add(name);
    run.closedEndS = endS;
    this.#size.file = null;
    this.#size.at = 0;
    this.#report(run, name, from, endS, now, false);
  }

  /**
   * The name and creation time of a file can be several seconds late, because FFmpeg studies a stream first.
   * The right start is the moment the file was finished minus its length.
   */
  #report(run, name, fromS, endS, now, cutOff) {
    const quiet = !this.#pieces && now - (run.lastAdvance ?? now) > 2_500;
    const ordinary = run.askedAt === null && !quiet && !cutOff;
    // On a busy computer the message can come late, but never early. The small step allows for a camera whose clock is slow.
    if (ordinary && this.#pieces && Number.isFinite(run.earliest)) {
      // Pieces come a little earlier or later each time. The time of the files follows slowly, or they would overlap.
      run.offset = run.offset === null ? run.earliest : run.offset + Math.max(-200, Math.min(200, run.earliest - run.offset));
      run.earliest += 100;
    }
    else if (ordinary) run.offset = Math.min(now - endS * 1000, (run.offset ?? Infinity) + 100);
    const endMs = run.offset === null
      ? Math.min(now, run.askedAt ?? now, quiet || cutOff ? run.lastAdvance ?? now : now)
      : run.offset + endS * 1000;
    const startMs = endMs - Math.max(0, endS - fromS) * 1000;
    this.emit('file', {
      sourceId: this.#source.id, slug: this.#source.slug, file: path.join(run.dir, name),
      startMs: Math.round(startMs), endMs: Math.round(endMs), cutOff,
    });
  }

  async #ended(run, why) {
    if (run.rest) this.#output(run, '\n');
    run.leave();
    try {
      const names = (await readdir(run.dir)).filter((f) => f.endsWith('.ts')).sort();
      if (!names.length) await rmdir(run.dir);                   // only works on an empty folder
      for (const name of names.filter((n) => !run.closed.has(n))) {
        const { size } = await stat(path.join(run.dir, name));
        const from = run.closed.size ? run.closedEndS : this.#firstPictureS(run);
        if (size > 0) this.#report(run, name, from, Math.max(from, run.last?.outS ?? from), Date.now(), true);
      }
    } catch (e) {
      this.#log.error(e, 'the last file could not be checked');
    }
    this.#run = null;
    if (run.askedAt !== null || !this.#wanted) {
      this.#log.info({ why }, 'stopped');
      this.emit('event', 'stopped', {});
      return;
    }
    const cause = causeOf(this.#lines.tail(), { answers: this.#asked && run.frames === 0 });
    this.#log.warn({ why, cause, pictures: run.frames }, 'FFmpeg ended, although nobody asked');
    if (cause === 'no-keyframe' && run.frames === 0) {
      this.#study = Math.min(this.#study + 1, this.#timing.studyS.length - 1);
      this.#log.info({ seconds: this.#timing.studyS[this.#study] }, 'no keyframe in time, looking longer next time');
    }
    this.#failed(NEEDS_A_PERSON.has(cause) ? cause : null, run.frames > 0);
  }

  #failed(cause, hadData) {
    const now = Date.now();
    this.#health.ended(now, hadData);
    this.#cause = cause;
    this.#restarts += 1;
    if (!this.#wanted) return;
    const { retryMs, slowRetryMs, causeMs } = this.#timing;
    const base = retryMs[Math.min(this.#failures, retryMs.length - 1)];
    // The random part keeps a hundred cameras from coming back in the same second.
    const wait = Math.round((cause ? Math.max(base, causeMs[cause] ?? slowRetryMs) : base) * (0.8 + Math.random() * 0.4));
    this.#failures += 1;
    this.#nextTryAt = now + wait;
    this.#retry = setTimeout(() => {
      this.#nextTryAt = null;
      this.#launching = this.#launch();
    }, wait);
    this.#log.info({ waitMs: wait }, 'trying again later');
    this.emit('event', hadData ? 'lost' : 'no-data', { cause, waitMs: wait });
  }
}
