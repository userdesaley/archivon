import { SaveError } from '../documents.js';

/** The addresses of the Live screen. */
export function liveRoutes(c, body) {
  return [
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
