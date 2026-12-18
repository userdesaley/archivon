import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { BRAND_DIR, I18N_DIR, VERSION } from '../shared/paths.js';

const PUBLIC_DIR = path.join(import.meta.dirname, 'public');
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

const OLD_REPORT_MS = 10_000;
const OLD_STORAGE_MS = 45_000;                                   // checking many files at once can take a while

/** What the recorder said last. When it is silent, nobody knows how the cameras are doing. */
function camerasNow(report, now) {
  if (!report) return { current: false, problems: [], cameras: [] };
  const current = now - report.at < OLD_REPORT_MS;
  return {
    current,
    problems: current ? report.problems : [],
    cameras: report.cameras.map((c) => (current ? c : { ...c, state: 'unknown', cause: null, fps: null, mbps: null, lastDataMs: null, nextTryMs: null })),
  };
}

function storageNow({ indexing, storage }, now) {
  const fresh = (r) => r !== undefined && now - r.at < OLD_STORAGE_MS;
  const locations = storage?.locations ?? [];
  return {
    current: fresh(indexing) && fresh(storage),
    problems: [...new Set([...(fresh(indexing) ? indexing.problems : []), ...(fresh(storage) ? storage.problems : [])])],
    waiting: fresh(indexing) ? indexing.waiting : null,
    quarantine: fresh(indexing) ? indexing.quarantine : null,
    locations: fresh(storage) ? locations : locations.map(({ id, name }) => ({ id, name, state: 'unknown', total: null, free: null, perDay: null, daysLeft: null, cleanup: null, missing: 0, unknown: 0, warnings: [] })),
  };
}

export function createApp({ basePath, getParts, getReports = () => ({}), log }) {
  const brand = JSON.parse(readFileSync(path.join(BRAND_DIR, 'brand.json'), 'utf8'));
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-cache',
    });
    next();
  });

  const site = express.Router();
  site.get('/health', (req, res) => {
    const now = Date.now();
    const parts = getParts().map(({ nextTryAt, ...p }) => ({
      ...p, nextTryInMs: nextTryAt === null ? null : Math.max(0, nextTryAt - now),
    }));
    const ok = parts.length > 0 && parts.every((p) => p.state === 'running');
    res.json({ status: ok ? 'ok' : 'degraded', version: VERSION, parts, recording: camerasNow(getReports().cameras, now), storage: storageNow(getReports(), now) });
  });
  site.get('/brand.json', (req, res) => res.json({ name: brand.name }));
  site.get('/logo.svg', (req, res) => res.sendFile(brand.logo, { root: BRAND_DIR }));
  site.use('/i18n', express.static(I18N_DIR, { index: false, cacheControl: false }));
  site.use(express.static(PUBLIC_DIR, { cacheControl: false }));
  app.use(basePath, site);

  app.use((req, res) => res.status(404).type('text').send('Not found'));
  // eslint-disable-next-line no-unused-vars -- Express recognises an error handler by its four parameters
  app.use((err, req, res, next) => {
    const code = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (code === 500) log.error(err, 'request failed');
    res.status(code).type('text').send(code === 500 ? 'Something went wrong' : 'Bad request');
  });
  return app;
}
