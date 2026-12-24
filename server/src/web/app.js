import path from 'node:path';
import express from 'express';
import { AccountError } from '../shared/accounts.js';
import { isDatabaseError } from '../shared/database.js';
import { ROOT } from '../shared/paths.js';
import { Secrets } from '../shared/secrets.js';
import { AskError } from '../shared/worker.js';
import { Alerts } from './alerts.js';
import { Brand } from './brand.js';
import { Documents, SaveError } from './documents.js';
import { FileError } from './files.js';
import { LastHour } from './last-hour.js';
import { LiveHub } from './live-view/hub.js';
import { Layouts } from './live-view/layouts.js';
import { PcLimits } from './live-view/limits.js';
import { newestEnd } from './live-view/piece-delay.js';
import { routes } from './routes.js';

export const PUBLIC_DIR = path.join(ROOT, 'server', 'public');
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:", "font-src 'self'", "connect-src 'self'",
  "media-src 'self' blob:", "worker-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const COOKIE = 'archivon_sid';
// A browser accepts and sends this one only over HTTPS. Two names, because both ways may be used on the server itself.
const SAFE_COOKIE = '__Secure-archivon_sid';
const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

/** An answer that is an error on purpose. `code` is the name of the text on the screen. */
export class Refusal extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

const cookieOf = (req) => (req.socket.encrypted ? SAFE_COOKIE : COOKIE);
const tokenOf = (req) => req.headers.cookie?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${cookieOf(req)}=`))?.slice(cookieOf(req).length + 1);
const hostOf = (header) => /^(\[[0-9a-f:.]+\]|[^:]+)(?::\d+)?$/i.exec(header ?? '')?.[1].toLowerCase() ?? '';

/** `getState` gives {parts, reports}: what the supervisor and the other parts said last. */
export function createApp({ basePath, accounts, db, config, getState, ask, log, fileTiming, limits, liveTiming }) {
  const app = express();
  const names = new Set(config?.web.network?.names ?? []);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' });
    // Another website could point its own name at this computer and then talk to Archivon from the user's browser.
    if (!LOOPBACK.test(req.headers.host ?? '') && !(req.socket.encrypted && names.has(hostOf(req.headers.host)))) throw new Refusal(421, 'wrong-address');
    next();
  });

  const brand = new Brand(config.dataDir);
  const documents = db ? new Documents({ db, config }) : null;
  const lastHour = db ? new LastHour({ db, documents }) : null;
  // It only looks at the state when somebody starts it. Without that the list stays as it is.
  const alerts = new Alerts({ config, db, log, getState, getHour: lastHour && (() => lastHour.get()) });
  const secrets = new Secrets(config.dataDir);
  const live = accounts && new LiveHub({ config, log, report: () => getState().reports.cameras, session: (token) => accounts.session(token), audit: (entry) => accounts.audit(entry), limits: limits ?? new PcLimits({ config, log }), timing: liveTiming, async newestEnd(id) {
    const source = (await documents.read('cameras')).value.find((x) => x.id === id);
    if (source?.protocol !== 'hls') return null;
    await secrets.load();
    return newestEnd(source, secrets.get(id), config.dataDir);
  } });
  const layouts = db && new Layouts({ db, cameras: async () => (await documents.read('cameras')).value });
  const context = {
    live, layouts, brand, secrets, folderSecrets: new Secrets(config.dataDir, 'folder-secrets'), documents, lastHour, alerts, accounts, db, config, getState, ask, log, fileTiming,
    ip: (req) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''),
    token: tokenOf,
    setCookie(res, token) {
      const age = token ? Math.round(config.access.maxDays * 86_400) : 0;
      res.append('Set-Cookie', `${cookieOf(res.req)}=${token ?? ''}; Path=${basePath}; Max-Age=${age}; HttpOnly; SameSite=Strict${res.req.socket.encrypted ? '; Secure' : ''}`);
    },
  };

  const site = express.Router();
  /** Every address has a rule: 'public', 'signed-in', or a permission. There is no way to add one without. */
  for (const { method, path: where, access, handle } of routes(context)) {
    site[method](where, async (req, res) => {
      if (method !== 'get') {
        // The cookie is not sent from other websites. This is a second lock: their scripts can't set this header.
        const { origin } = req.headers;
        if (req.headers['x-archivon'] !== '1' || (origin !== undefined && origin !== `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`)) throw new Refusal(403, 'foreign-request');
      }
      if (access !== 'public') {
        if (!accounts) throw new Refusal(503, 'database');
        req.user = await accounts.session(tokenOf(req));
        if (!req.user) throw new Refusal(401, 'sign-in');
        // The old password was only good for coming in. Until there is a new one, nothing else is possible.
        if (req.user.mustChange && !['/api/me', '/api/password', '/api/sign-out'].includes(where)) throw new Refusal(403, 'password-change');
        if (access !== 'signed-in' && !req.user.permissions.includes(access)) throw new Refusal(403, 'not-allowed');
      }
      await handle(req, res);
    });
  }
  site.use('/api', () => { throw new Refusal(404, 'not-found'); });
  site.get('/logo', (req, res) => {
    const { type, file } = brand.logo();
    // Opened on its own, not even a forgotten script in it could run.
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.sendFile(file, { headers: { 'Content-Type': type }, dotfiles: 'allow', cacheControl: false });
  });
  site.use(express.static(PUBLIC_DIR, { cacheControl: false }));
  // The addresses of screens, such as /playback, all show the same page.
  site.get(/^\/[a-z-]*$/, (req, res) => res.sendFile('index.html', { root: PUBLIC_DIR }));
  app.use(basePath, site);

  app.use(() => { throw new Refusal(404, 'not-found'); });
  // eslint-disable-next-line no-unused-vars -- Express recognises an error handler by its four parameters
  app.use((err, req, res, next) => {
    if (res.headersSent) { res.destroy(); return; }
    let status = 500;
    let body = { error: 'failed' };
    if (err instanceof AskError) [status, body] = [{ 'no-answer': 503, failed: 500 }[err.code] ?? 409, { error: err.code }];
    else if (err instanceof SaveError) [status, body] = [err.status, { error: err.code, issues: err.issues }];
    else if (err instanceof Refusal || err instanceof FileError) [status, body] = [err.status, { error: err.code }];
    else if (err instanceof AccountError) [status, body] = [{ 'too-many-tries': 429, 'not-allowed': 403, 'more-than-own': 403 }[err.code] ?? 400, { error: err.code, waitS: err.waitS }];
    else if (isDatabaseError(err)) [status, body] = [503, { error: 'database' }];
    else if (err.status >= 400 && err.status < 500) [status, body] = [err.status, { error: err.status === 413 ? 'too-large' : 'bad-request' }];
    else log.error(err, 'request failed');
    res.status(status).json(body);
  });
  app.alerts = alerts;
  app.live = live;
  return app;
}
