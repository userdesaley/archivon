import express from 'express';
import { pipeline } from 'node:stream/promises';
import { adminRoutes } from './admin-routes.js';
import { liveRoutes } from './live-view/routes.js';
import { liveStatus } from './live.js';
import { Files, readRangeHeader } from './files.js';
import { Repacker } from './repack.js';
import { playlist, readRange, Recordings } from './recordings.js';
import { statusFor } from './status.js';

const json = express.json({ limit: '200kb' });
const body = (req, res) => new Promise((resolve, reject) => { json(req, res, (e) => (e ? reject(e) : resolve(req.body ?? {}))); });

/** All addresses with data. `access` is 'public', 'signed-in', or the permission that is needed. */
export function routes(c) {
  const live = liveStatus(c);
  const recordings = new Recordings(c.db, c.documents);
  const files = new Files({
    db: c.db, config: c.config, timing: c.fileTiming,
    locationStates: () => new Map((c.getState().reports.storage?.locations ?? []).map((l) => [l.id, l.state])),
  });
  const repacker = c.repacker ?? new Repacker({ ffmpegDir: c.config?.recorder.ffmpegDir ?? null });
  const played = new Map();                                      // what was noted in the audit log a moment ago

  /** The camera and range of a request, or an answer that says what is wrong. */
  async function asked(req, res) {
    const range = readRange(req.query);
    if (range.error) { res.status(400).json({ error: range.error }); return null; }
    const camera = await recordings.camera(req.user, req.query.camera);
    if (!camera) { res.status(404).json({ error: 'not-found' }); return null; }
    return { camera, ...range };
  }
  async function notePlayback(req, { camera, from, to }) {
    if (!c.config.access.auditPlayback) return;
    const now = Date.now();
    const key = `${req.user.id} ${camera.id} ${from} ${to}`;
    for (const [k, at] of played) if (now - at > 10 * 60_000) played.delete(k);
    if (played.has(key)) return;                                 // the same search, opened again
    played.set(key, now);
    await c.accounts.audit({ action: 'playback', userId: req.user.id, username: req.user.username, ip: c.ip(req), detail: { camera: camera.name, cameraId: camera.id, from: new Date(from), to: new Date(to) } });
  }
  return [
    { method: 'get', path: '/health', access: 'public', handle: (req, res) => { res.json({ status: 'running' }); } },
    { method: 'get', path: '/api/brand', access: 'public', handle: (req, res) => { const { name, logo } = c.brand.get(); res.json({ name, logo }); } },

    { method: 'post', path: '/api/sign-in', access: 'public', async handle(req, res) {
      const { username, password } = await body(req, res);
      if (!c.accounts) { res.status(503).json({ error: 'database' }); return; }
      const { token, user } = await c.accounts.signIn({ username, password, ip: c.ip(req) });
      c.setCookie(res, token);
      res.json({ user });
    } },
    { method: 'post', path: '/api/sign-out', access: 'signed-in', async handle(req, res) {
      await c.accounts.signOut(c.token(req), c.ip(req));
      c.setCookie(res, null);
      res.json({});
    } },
    { method: 'get', path: '/api/me', access: 'signed-in', handle: (req, res) => { res.json({ user: req.user }); } },
    { method: 'post', path: '/api/password', access: 'signed-in', async handle(req, res) {
      const { before, after } = await body(req, res);
      await c.accounts.changeOwnPassword(req.user, { before, after, ip: c.ip(req) });
      c.setCookie(res, null);
      res.json({});
    } },

    ...liveRoutes(c, body),
    { method: 'get', path: '/api/cameras', access: 'playback.view', async handle(req, res) { res.json({ cameras: await recordings.cameras(req.user) }); } },
    { method: 'get', path: '/api/recordings', access: 'playback.view', async handle(req, res) {
      const a = await asked(req, res);
      if (!a) return;
      const asOf = Date.now();
      const status = c.getState().reports.cameras?.cameras.find((x) => x.id === a.camera.id);
      res.json({ ...a, asOf, segments: await recordings.find(a.camera.id, a.from, a.to, asOf), writingSince: status?.writingSinceMs ?? null });
    } },
    { method: 'get', path: '/api/playlist.m3u8', access: 'playback.view', async handle(req, res) {
      const a = await asked(req, res);
      if (!a) return;
      const asOf = Number(req.query.asOf) || Date.now();
      const all = await recordings.find(a.camera.id, a.from, a.to, asOf);
      // Some browsers can't play H.265. They ask for the rest only.
      const segments = req.query.without === 'hevc' ? all.filter((s) => s.codec !== 'hevc') : all;
      await notePlayback(req, a);
      res.type('application/vnd.apple.mpegurl').set('Cache-Control', 'no-store').send(playlist(segments, new Set(String(req.query.skip ?? '').split(','))));
    } },
    { method: 'get', path: '/api/segment/:id.ts', access: 'playback.view', async handle(req, res) {
      const entry = await files.entry(req.params.id);
      if (!entry || !await recordings.camera(req.user, entry.sourceId)) { res.status(404).json({ error: 'not-found' }); return; }
      if (entry.container === 'mp4') {
        const old = await files.oldFile(entry);
        if (!old) { res.status(404).json({ error: 'not-found' }); return; }
        const gone = new AbortController();
        res.on('close', () => gone.abort());
        if (res.destroyed || res.closed) return;                   // it left while we were looking, and that is not told again
        await repacker.send(old, res, gone.signal);
        return;
      }
      const file = await files.open(req.params.id);
      if (!file) { res.status(404).json({ error: 'not-found' }); return; }
      const part = readRangeHeader(req.headers.range, file.size);
      res.set({ 'Content-Type': 'video/mp2t', 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes' });
      if (part === false || file.size === 0) { file.close(); res.status(416).set('Content-Range', `bytes */${file.size}`).end(); return; }
      const { from, to } = part ?? { from: 0, to: file.size - 1 };
      if (part) res.status(206).set('Content-Range', `bytes ${from}-${to}/${file.size}`);
      res.set('Content-Length', String(to - from + 1));
      try { await pipeline(file.read(from, to), res); } catch { res.destroy(); } finally { file.close(); }   // the browser left, or the folder stopped answering
    } },

    { method: 'get', path: '/api/status', access: 'health.view', handle: (req, res) => { res.json(statusFor(req.user, c.getState())); } },
    { method: 'get', path: '/api/status/live', access: 'health.view', handle: live },
    ...adminRoutes({ ...c, recordings }, body),
  ];
}
