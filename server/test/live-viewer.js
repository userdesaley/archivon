// What the tests of live view need: a camera that is being recorded, and a viewer without a browser.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { buildArgs } from '../src/recorder/ffmpeg.js';
import { HEAD, NEWS } from '../src/web/live-view/frames.js';
import { cleanup, FFMPEG, signIn, waitFor } from './helpers.js';

let runs = 0;
/** Records the video again and again in real time, into a new folder, just as the recorder does it. {run, stop()} */
export function recordAlong(t, { video, workDir, slug, segmentS = 3, sound = false }) {
  const run = `20261225T${String(runs += 1).padStart(9, '0')}Z`;
  const runDir = path.join(workDir, slug, run);
  mkdirSync(runDir, { recursive: true });
  const all = buildArgs({ protocol: 'udp-unicast', address: '127.0.0.1', port: 1, networkCard: '127.0.0.1', preset: 'lan', audio: sound }, { runDir, segmentS, studyS: 5 });
  const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-stream_loop', '-1', '-i', video, ...all.slice(all.indexOf('-map'))], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, TZ: 'UTC' } });
  const ended = once(child, 'exit');
  const stop = async () => { child.kill('SIGKILL'); await ended; };
  cleanup(t, stop);
  return { run, runDir, stop };
}

/** What the recorder says about a camera. */
export const said = (id, over = {}) => ({ id, slug: id, name: `Camera ${id}`, groups: [], pid: 1, state: 'healthy', cause: null, fps: 25, mbps: 0.3, lastDataMs: 100, restarts: 0, writingSinceMs: null, nextTryMs: null, run: null, pieces: false, ...over });

/** A computer that always has room, unless a test says otherwise. */
export const roomy = () => ({ why: null, bad: false, running: false, start() { this.running = true; }, stop() { this.running = false; }, whyNot() { return this.why; }, opened() {}, trouble() { const b = this.bad; this.bad = false; return b; }, status() { return {}; } });

/** One window. `news`: everything it was told, `streams`: Map(number -> {bytes, parts, data}), `open`: Map(camera -> what was told). */
export async function watch(t, url, user, { keep = false } = {}) {
  const cookie = typeof user === 'string' ? user : await signIn(url, user);
  const gone = new AbortController();
  const v = { cookie, news: [], streams: new Map(), open: new Map(), full: new Map(), cameras: [], step: 0, bytes: 0, ended: false, paused: null, view: null };
  const res = await fetch(`${url}api/live/stream`, { headers: { cookie }, signal: gone.signal });
  v.status = res.status;
  if (!res.ok) return v;
  let rest = Buffer.alloc(0);
  const hear = (n) => {
    v.news.push(n);
    if (n.type === 'hello') v.view = n.view;
    else if (n.type === 'cameras') v.cameras = n.cameras;
    else if (n.type === 'open') { v.open.set(n.id, n); v.full.delete(n.id); } else if (n.type === 'full') { v.full.set(n.id, n.why); v.open.delete(n.id); }
  };
  v.done = (async () => {
    try {
      for await (const chunk of res.body) {
        if (v.paused) await v.paused;
        v.bytes += chunk.length;
        rest = rest.length ? Buffer.concat([rest, chunk]) : Buffer.from(chunk);
        let o = 0;
        while (rest.length - o >= HEAD && rest.length - o >= HEAD + rest.readUInt32BE(o + 5)) {
          const content = rest.subarray(o + HEAD, o + HEAD + rest.readUInt32BE(o + 5));
          if (rest[o] === NEWS) hear(JSON.parse(content.toString()));
          else {
            const n = rest.readUInt32BE(o + 1);
            if (!v.streams.has(n)) v.streams.set(n, { bytes: 0, parts: 0, data: [] });
            const s = v.streams.get(n);
            s.bytes += content.length; s.parts += 1; s.last = Date.now(); s.first ??= rest.readDoubleBE(o + 9); s.time = rest.readDoubleBE(o + 9);
            if (keep) s.data.push(Buffer.from(content));
          }
          o += HEAD + content.length;
        }
        rest = rest.subarray(o);
      }
    } catch { /* it was closed */ }
    v.ended = true;
  })();
  v.wish = async (ids, { turn = 0, step } = {}) => {
    const body = { view: v.view, step: step ?? (v.step += 1), cameras: ids.map((x) => (typeof x === 'string' ? { id: x, turn } : x)) };
    const r = await fetch(`${url}api/live/cameras`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify(body) });
    return { status: r.status, ...await r.json() };
  };
  /** Which cameras sent something in the last `ms`. */
  v.alive = (ms = 700) => [...v.open].filter(([, o]) => Date.now() - (v.streams.get(o.stream)?.last ?? 0) < ms).map(([id]) => id).sort();
  let goOn = () => {};
  /** From now on this window takes nothing any more, as when its computer sleeps. */
  v.hold = () => { v.paused = new Promise((resolve) => { goOn = resolve; }); };
  v.close = async () => { v.paused = null; goOn(); gone.abort(); await v.done; };
  cleanup(t, v.close);
  await waitFor('the greeting', () => v.view, 10_000);
  return v;
}
