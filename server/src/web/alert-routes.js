import { rulesWith } from '../shared/alert-rules.js';
import { maySee } from '../shared/permissions.js';
import { SaveError } from './documents.js';

const HOURS = [1, 4, 24];

/** The addresses for alerts. */
export function alertRoutes(c, { change, read, versions }) {
  const { accounts, alerts, documents } = c;
  const time = (x) => { const n = Number(x); return x && Number.isSafeInteger(n) ? n : undefined; };

  /** What may be paused: everything only by somebody who sees everything. */
  async function target(user, { scope, target: id }) {
    const { value } = await documents.read('cameras');
    if (scope === 'all' && user.groups === null) return { scope, target: null, name: null };
    if (scope === 'group' && typeof id === 'string' && (user.groups === null ? value.some((x) => x.groups.includes(id)) : user.groups.includes(id))) return { scope, target: id, name: id };
    const camera = scope === 'camera' ? value.find((x) => x.id === id && maySee(user.groups, x.groups)) : null;
    if (!camera) throw new SaveError(404, 'not-found');
    return { scope, target: camera.id, name: camera.name, groups: camera.groups };
  }

  return [
    read('/api/alerts', 'alerts.view', async ({ user }) => ({ alerts: alerts.current(user), pauses: alerts.pauses(user) })),
    read('/api/alerts/count', 'alerts.view', async ({ user }) => ({ unchecked: alerts.unchecked(user) })),
    read('/api/alerts/earlier', 'alerts.view', async ({ user, query: q }) => ({ alerts: await alerts.history(user, { rule: q.rule, camera: q.camera, from: time(q.from), to: time(q.to), before: q.before }) })),
    change('/api/alerts/check', 'alerts.manage', async ({ ids, checked }, who) => {
      if (!Array.isArray(ids) || ids.length > 1000 || typeof checked !== 'boolean') throw new SaveError(400, 'bad-request');
      return { count: await alerts.check(who.actor, ids.filter((x) => typeof x === 'string'), checked) };
    }),
    change('/api/alerts/pause', 'alerts.manage', async ({ hours, ...rest }, who) => {
      if (!HOURS.includes(hours)) throw new SaveError(400, 'bad-request');
      const pause = await target(who.actor, rest);
      await alerts.pause(who.actor, pause, hours);
      await accounts.audit({ ...who, action: 'alerts-paused', detail: { ...(pause.name ? { [pause.scope]: pause.name } : { all: true }), hours } });
    }),
    change('/api/alerts/resume', 'alerts.manage', async ({ id }, who) => {
      if (!await alerts.resume(who.actor, id)) throw new SaveError(404, 'not-found');
      await accounts.audit({ ...who, action: 'alerts-resumed' });
    }),
    read('/api/alerts/rules', 'alerts.view', async () => { const { value, version, broken } = await documents.read('alerts'); return { rules: rulesWith(value), version, broken }; }),
    change('/api/alerts/rules/save', 'alerts.manage', async ({ rules, version }, who) => {
      // The rules are for everybody.
      if (who.actor.groups !== null) throw new SaveError(403, 'not-allowed');
      const saved = await documents.save('alerts', version, (old) => ({ ...old, ...rules }), who);
      await accounts.audit({ ...who, action: 'alerts-changed', detail: rules });
      return { version: saved.version };
    }),
    ...versions('/api/alerts/rules', 'alerts', 'alerts.view', 'alerts.manage'),
  ];
}
