import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { BRAND_DIR } from '../shared/paths.js';
import { liveStatus } from './live.js';
import { statusFor } from './status.js';

const json = express.json({ limit: '10kb' });
const body = (req, res) => new Promise((resolve, reject) => { json(req, res, (e) => (e ? reject(e) : resolve(req.body ?? {}))); });

/** All addresses with data. `access` is 'public', 'signed-in', or the permission that is needed. */
export function routes(c) {
  const brand = JSON.parse(readFileSync(path.join(BRAND_DIR, 'brand.json'), 'utf8'));
  const live = liveStatus(c);
  return [
    { method: 'get', path: '/health', access: 'public', handle: (req, res) => { res.json({ status: 'running' }); } },
    { method: 'get', path: '/api/brand', access: 'public', handle: (req, res) => { res.json({ name: brand.name }); } },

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

    { method: 'get', path: '/api/status', access: 'health.view', handle: (req, res) => { res.json(statusFor(req.user, c.getState())); } },
    { method: 'get', path: '/api/status/live', access: 'health.view', handle: live },
  ];
}
