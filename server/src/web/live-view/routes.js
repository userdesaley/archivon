import { SaveError } from '../documents.js';

/** The addresses of the Live screen. */
export function liveRoutes(c, body) {
  const change = (path, job) => ({ method: 'post', path, access: 'live.view', async handle(req, res) { res.json(await job(req.user, await body(req, res)) ?? {}); } });
  return [
    { method: 'get', path: '/api/live/layouts', access: 'live.view', async handle(req, res) { res.json(await c.layouts.list(req.user)); } },
    change('/api/live/layouts/last', (user, b) => c.layouts.keep(user, b)),
    change('/api/live/layouts/save', (user, b) => c.layouts.save(user, b)),
    change('/api/live/layouts/remove', (user, { id }) => c.layouts.remove(user, id)),
    { method: 'get', path: '/api/live/stream', access: 'live.view', handle: (req, res) => c.live.connect({ res, token: c.token(req), user: req.user, ip: c.ip(req) }) },
    { method: 'post', path: '/api/live/cameras', access: 'live.view', async handle(req, res) {
      const { view, step, cameras } = await body(req, res);
      const done = await c.live.wish({ token: c.token(req), user: req.user, view, step, cameras });
      if (done === false) throw new SaveError(400, 'bad-request');
      if (done === null) throw new SaveError(404, 'not-found');  // the connection ended meanwhile; the browser makes a new one
      res.json(done);
    } },
  ];
}
