import express from 'express';
import { PERMISSIONS } from '../shared/permissions.js';
import { settingsOf } from '../shared/settings.js';
import { alertRoutes } from './alert-routes.js';
import { MAX_LOGO } from './brand.js';
import { deletionRoutes } from './deletion-routes.js';
import { deviceRoutes } from './device-routes.js';
import { SaveError } from './documents.js';
import { overviewRoutes } from './overview-routes.js';

const raw = express.raw({ type: () => true, limit: MAX_LOGO + 1 });
const named = ({ _id, knows: _, ...rest }) => { void _; return { id: _id, ...rest }; };

/** The addresses of the administration screens. */
export function adminRoutes(c, body) {
  const { accounts, documents, brand } = c;
  const by = (req) => ({ actor: req.user, userId: req.user.id, username: req.user.username, ip: c.ip(req) });
  /** An address that changes something. */
  const change = (path, access, job) => ({ method: 'post', path, access, async handle(req, res) { res.json(await job(await body(req, res), by(req), req) ?? {}); } });
  const read = (path, access, job) => ({ method: 'get', path, access, async handle(req, res) { res.json(await job(req)); } });

  /** History and "bring back" for one kind of document. A list that names every camera is only for users who may see them all. */
  const versions = (path, kind, view, manage) => [
    read(`${path}/history`, view, async (req) => ({ changes: req.user.groups === null ? await documents.history(kind, req.query.before) : [] })),
    change(`${path}/bring-back`, manage, async ({ id, version }, who) => {
      if (who.actor.groups !== null) throw new SaveError(403, 'not-allowed');
      await documents.bringBack(kind, id, version, who);
      await accounts.audit({ ...who, action: `${kind}-brought-back`, detail: { change: id } });
    }),
  ];

  return [
    ...alertRoutes(c, { change, read, versions }),
    ...overviewRoutes(c, { change, read }),
    ...deviceRoutes(c, { change, read, versions }),
    ...deletionRoutes(c, { change, read }),
    read('/api/users', 'users.view', async () => ({ users: await accounts.users(), roles: (await accounts.roles()).map(named) })),
    change('/api/users/add', 'users.manage', ({ username, name, password, role, mustChange }, who) => accounts.addUser({ username, name, password, role, mustChange: mustChange === true }, who)),
    change('/api/users/change', 'users.manage', ({ username, role, disabled }, who) => accounts.changeUser(username, { ...(role === undefined ? {} : { role }), ...(disabled === undefined ? {} : { disabled: disabled === true }) }, who)),
    change('/api/users/password', 'users.manage', ({ username, password, mustChange }, who) => accounts.setPassword(username, password, who, { mustChange: mustChange === true && username !== who.username })),
    change('/api/users/sign-out', 'users.manage', ({ username }, who) => accounts.endSessionsOf(username, who)),

    read('/api/roles', 'users.view', async () => ({ permissions: PERMISSIONS, roles: (await accounts.roles()).map(named), groups: (await c.db.sources.distinct('groups')).filter(Boolean).sort() })),
    change('/api/roles/save', 'roles.manage', async ({ id, name, permissions, groups }, who) => {
      if (id) await accounts.changeRole(id, { name, permissions, groups }, who); else await accounts.addRole({ name, permissions, groups: groups === undefined ? 'missing' : groups }, who);   // never all cameras by accident
    }),
    change('/api/roles/remove', 'roles.manage', ({ id }, who) => accounts.removeRole(id, who)),

    read('/api/audit', 'audit.view', async ({ query: q }) => {
      const time = (x) => { const n = Number(x); return x && Number.isSafeInteger(n) ? n : undefined; };
      return { entries: await accounts.findAudit({ who: q.who, action: q.action, from: time(q.from), to: time(q.to), before: String(q.before ?? '') }) };
    }),

    read('/api/settings', 'config.view', async () => { const { version, broken } = await documents.read('settings'); return { values: settingsOf(c.config), version, broken }; }),
    change('/api/settings/save', 'config.manage', async ({ values, version }, who) => {
      const saved = await documents.save('settings', version, (old) => ({ ...old, ...values }), who);
      await accounts.audit({ ...who, action: 'settings-changed', detail: values });
      return { version: saved.version };
    }),
    ...versions('/api/settings', 'settings', 'config.view', 'config.manage'),

    read('/api/branding', 'config.view', async () => brand.get()),
    change('/api/branding/name', 'config.manage', async ({ he, en }, who) => { await brand.setName({ he, en }); await accounts.audit({ ...who, action: 'brand-changed', detail: { he, en } }); return brand.get(); }),
    change('/api/branding/standard-logo', 'config.manage', async (_, who) => { await brand.standardLogo(); await accounts.audit({ ...who, action: 'brand-changed', detail: { logo: 'standard' } }); return brand.get(); }),
    { method: 'post', path: '/api/branding/logo', access: 'config.manage', async handle(req, res) {
      await new Promise((resolve, reject) => { raw(req, res, (e) => (e ? reject(e) : resolve())); });
      await brand.setLogo(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
      await accounts.audit({ ...by(req), action: 'brand-changed', detail: { logo: 'new' } });
      res.json(brand.get());
    } },
  ];
}
