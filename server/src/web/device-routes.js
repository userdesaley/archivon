import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { parseSources } from '../recorder/sources.js';
import { isUrlType, originOf, takeApart } from '../shared/camera-address.js';
import { ListError } from '../shared/list-file.js';
import { cleanPath, shareOf } from '../shared/network-path.js';
import { maySee } from '../shared/permissions.js';
import { suggestSlug } from '../shared/slug.js';
import { camerasFrom } from './csv.js';
import { SaveError } from './documents.js';
import { statusFor } from './status.js';

const MAX_LINES = 500;

/** The network cards of this computer, for receiving from cameras. */
const networkCards = () => Object.entries(os.networkInterfaces()).flatMap(([name, list]) => list.filter((i) => i.family === 'IPv4').map(({ address, internal }) => ({ name, address, internal })));

/** The addresses for cameras and storage folders. */
export function deviceRoutes(c, { change, read, versions }) {
  const { accounts, documents, db, ask, secrets, folderSecrets } = c;
  const notFound = () => new SaveError(404, 'not-found');
  const groupsOf = (cameras) => [...new Set(cameras.flatMap((x) => x.groups))].sort();

  /** A camera that this user may see, or "not found", as if it did not exist. */
  const find = (list, id, user) => { const x = list.find((y) => y.id === id); if (!x || !maySee(user.groups, x.groups)) throw notFound(); return x; };
  const findNow = async (id, user) => find((await documents.read('cameras')).value, id, user);

  /** Someone who is limited to groups can't take a camera out of them, or put one into a foreign group. */
  function checkGroups(user, before, after) {
    if (user.groups === null) return;
    const own = (g) => user.groups.includes(g);
    const foreign = (x) => x.filter((g) => !own(g)).sort().join('\n');
    if (!Array.isArray(after) || !after.some(own) || foreign(after) !== foreign(before)) throw new SaveError(400, 'mistakes', [{ field: 'groups', code: 'own' }]);
  }
  async function checkLocation(id) {
    if (id !== undefined && !(await documents.read('locations')).value.some((l) => l.id === id && !l.readOnly)) throw new SaveError(400, 'mistakes', [{ field: 'location', code: 'invalid' }]);
  }
  /**
   * Separates what is secret from what goes into the camera file. `password` is undefined when nobody typed one.
   * A stored password is used again only for the same computer: otherwise somebody who may change cameras, but does
   * not know the password, could send it to a computer of their own.
   * Returns {entry, secret}. secret: null for none, undefined when it stays as it is.
   */
  function separate(camera, before, password) {
    const { hasPassword: _, status: __, password: ___, ...entry } = camera;
    void _; void __; void ___;
    if (!isUrlType(entry.protocol)) return { entry, secret: null };
    const parts = takeApart(entry.url);
    const old = before ? secrets.get(before.id) : null;
    entry.url = parts.url;
    entry.user = parts.user || entry.user || undefined;
    const origin = originOf(entry.url);
    const mine = old?.origin === origin && before?.url !== undefined ? old : null;
    const keepEnd = parts.end === undefined && camera.secretEnd === true && before?.secretEnd === true && before.url === entry.url && mine !== null;
    const end = parts.end ?? (keepEnd ? mine.end : undefined);
    entry.secretEnd = end === undefined ? undefined : true;
    const typed = parts.password ?? (typeof password === 'string' ? password : undefined);
    if (entry.user === undefined && end === undefined) return { entry, secret: null };
    if (origin === null) return { entry, secret: undefined };    // the address is wrong, which is said elsewhere
    if (entry.user !== undefined && typed === undefined && mine?.password === undefined) throw new SaveError(400, 'mistakes', [{ field: 'password', code: old ? 'again' : 'missing' }]);
    if ((typed ?? '').length > 200 || /[\u0000-\u001f]/.test(typed ?? '')) throw new SaveError(400, 'mistakes', [{ field: 'password', code: 'invalid' }]);
    const secret = { origin, ...(entry.user === undefined ? {} : { password: typed ?? mine.password }), ...(end === undefined ? {} : { end }) };
    return { entry, secret: JSON.stringify(secret) === JSON.stringify(old) ? undefined : secret };
  }
  const hasPassword = (x) => isUrlType(x.protocol) && secrets.get(x.id)?.origin === originOf(x.url);

  /** Keeps the mistakes of one entry. One in another entry would be a mistake that was there before. */
  async function naming(index, job) {
    try { return await job(); } catch (e) {
      if (e instanceof SaveError && e.issues) e.issues = e.issues.filter((i) => i.index === undefined || i.index === null || i.index === index()).map(({ field, code }) => ({ field, code }));
      throw e;
    }
  }

  const cameras = [
    read('/api/sources', 'sources.view', async ({ user }) => {
      const [{ value, version, broken }, folders] = await Promise.all([documents.read('cameras'), documents.read('locations')]);
      const seen = value.filter((x) => maySee(user.groups, x.groups));
      await secrets.load();
      const states = new Map(statusFor(user, c.getState()).recording.cameras.map((x) => [x.id, x]));
      return {
        version, broken, cameras: seen.map((x) => { const s = states.get(x.id); return { ...x, ...(isUrlType(x.protocol) ? { hasPassword: hasPassword(x) } : {}), status: s ? { state: s.state, cause: s.cause } : { state: 'unknown', cause: null } }; }),
        groups: user.groups ?? groupsOf(value), cards: networkCards(), folders: folders.value.filter((l) => !l.readOnly).map(({ id, name, default: d }) => ({ id, name, default: d })),
      };
    }),
    change('/api/sources/save', 'sources.manage', async ({ camera, version, password }, who) => {
      if (typeof camera !== 'object' || camera === null) throw new SaveError(400, 'mistakes', []);
      await checkLocation(camera.location);
      const id = camera.id ?? randomUUID();
      let index;
      let secret;
      await secrets.load();
      const saved = await naming(() => index, () => documents.save('cameras', version, (list) => {
        const before = camera.id ? find(list, id, who.actor) : null;
        checkGroups(who.actor, before?.groups ?? [], camera.groups);
        index = before ? list.indexOf(before) : list.length;
        const slug = camera.slug || before?.slug || suggestSlug(camera.name, list.map((x) => x.slug));
        const apart = separate(camera, before, password);
        ({ secret } = apart);
        list[index] = { ...apart.entry, id, slug };
        return list;
      }, who, () => (secret ? [id] : [])));
      // The recorder may see the new list first. It then waits for the password, and never uses one for another computer.
      await secrets.change(secret === undefined ? {} : { [id]: secret }, saved.value.map((x) => x.id));
      // The indexer does this too, but only later. A camera that is removed before that would keep its old name for ever.
      await db.sources.updateOne({ _id: id }, { $set: { name: saved.value.find((x) => x.id === id).name } });
      await accounts.audit({ ...who, action: 'cameras-changed', detail: { camera: String(camera.name), cameraId: id } });
      return { id, version: saved.version };
    }),
    change('/api/sources/remove', 'sources.manage', async ({ id, version }, who) => {
      let name;
      const saved = await documents.save('cameras', version, (list) => { ({ name } = find(list, id, who.actor)); return list.filter((x) => x.id !== id); }, who);
      await secrets.change({}, saved.value.map((x) => x.id));
      await accounts.audit({ ...who, action: 'cameras-changed', detail: { camera: name, cameraId: id, removed: true } });
    }),
    change('/api/sources/restart', 'sources.restart', async ({ id }, who) => {
      const { name } = await findNow(id, who.actor);
      await ask('recorder', 'restart-camera', { id });
      await accounts.audit({ ...who, action: 'camera-restarted', detail: { camera: name, cameraId: id } });
    }),
    change('/api/sources/try', 'sources.manage', async ({ camera, password }, who) => {
      const { value } = await documents.read('cameras');
      await secrets.load();
      const before = typeof camera?.id === 'string' ? find(value, camera.id, who.actor) : null;
      const { entry, secret } = separate(camera ?? {}, before, password);
      const { id: _, location: __, ...rest } = entry;
      void _; void __;
      let source;
      try {
        [source] = parseSources(JSON.stringify([{ ...rest, name: 'x', groups: [], id: randomUUID(), slug: 'x' }]));
      } catch (e) {
        if (e instanceof ListError) throw new SaveError(400, 'mistakes', e.issues.map(({ field, code }) => ({ field, code })));
        throw e;
      }
      const url = source.url !== undefined;
      const other = value.find((x) => (url ? x.url === source.url && !x.secretEnd && !source.secretEnd : x.address !== undefined && x.address === source.address && x.port === source.port));
      if (other && !maySee(who.actor.groups, other.groups)) throw new SaveError(400, 'mistakes', [{ field: url ? 'url' : 'port', code: 'duplicate' }]);
      const result = await ask('recorder', 'try-camera', { source: before ? { ...source, id: before.id } : source, secret: secret === undefined ? secrets.get(before.id) : secret }, 32_000);
      if (!result.known) return result;
      const last = await db.recordings.findOne({ sourceId: result.known }, { sort: { startUtc: -1 }, projection: { video: 1 } });
      return { ...result, codec: last?.video?.codec ?? null, width: last?.video?.width ?? null, height: last?.video?.height ?? null };
    }),
    change('/api/sources/import', 'sources.manage', async ({ text, version, add }, who) => {
      if (typeof text !== 'string') throw new SaveError(400, 'csv-empty');
      const table = camerasFrom(text);
      if (!text.trim() || (!table.cameras.length && !table.missing.length)) throw new SaveError(400, 'csv-empty');
      if (table.missing.length) throw new SaveError(400, 'csv-columns', table.missing.map((field) => ({ field, code: 'missing' })));
      if (table.cameras.length > MAX_LINES) throw new SaveError(400, 'csv-long');
      let lines = [];
      const job = (list) => {
        const taken = [...list.map((x) => x.slug), ...table.cameras.map((x) => x.camera.slug)].filter(Boolean);
        lines = table.cameras.map(({ line, camera, password }) => {
          const slug = camera.slug || suggestSlug(camera.name, taken);
          taken.push(slug);
          const entry = { line, camera: { id: randomUUID(), ...camera, slug }, issues: [], secret: null };
          try { const apart = separate(entry.camera, null, password); entry.camera = apart.entry; entry.secret = apart.secret ?? null; } catch (e) { entry.issues = e.issues; entry.camera.url = takeApart(camera.url).url; return entry; }
          try { [entry.camera] = parseSources(JSON.stringify([entry.camera])); } catch (e) { entry.issues = (e.issues ?? [{ field: '', code: 'invalid' }]).map(({ field, code }) => ({ field, code })); }
          try { checkGroups(who.actor, [], entry.camera.groups); } catch (e) { entry.issues.push(...e.issues); }
          return entry;
        });
        const good = lines.filter((x) => !x.issues.length);
        try { parseSources(JSON.stringify([...list, ...good.map((x) => x.camera)]), list); } catch (e) {
          for (const { index, field, code } of e.issues ?? []) if (index >= list.length) good[index - list.length].issues.push({ field, code });
        }
        return [...list, ...good.filter((x) => !x.issues.length).map((x) => x.camera)];
      };
      let next = version;
      if (add === true) {
        const saved = await documents.save('cameras', version, job, who);
        next = saved.version;
        await secrets.change(Object.fromEntries(lines.filter((x) => !x.issues.length && x.secret).map((x) => [x.camera.id, x.secret])), saved.value.map((x) => x.id));
        await accounts.audit({ ...who, action: 'cameras-changed', detail: { cameras: lines.filter((x) => !x.issues.length).length, added: true } });
      } else job((await documents.read('cameras')).value);
      return { version: next, unknownColumns: table.unknownColumns, lines: lines.map(({ line, camera, issues }) => ({ line, issues, name: camera.name, slug: camera.slug, protocol: camera.protocol, address: camera.address, port: camera.port, url: camera.url, secretEnd: camera.secretEnd, user: camera.user, groups: camera.groups })) };
    }),
    ...versions('/api/sources', 'cameras', 'sources.view', 'sources.manage'),
  ];

  /**
   * The login of a network folder, as for cameras: the password is kept apart, and belongs to one shared folder. After a
   * change of the path to another one it must be typed again, so that nobody can send it to a computer of their own.
   * Returns {entry, secret}. secret: null for none, undefined when it stays as it is.
   */
  function loginOf(folder, before, password) {
    const { hasPassword: _, status: __, password: ___, ...entry } = folder;
    void _; void __; void ___;
    if (typeof entry.root === 'string') entry.root = cleanPath(entry.root);
    entry.login = typeof entry.login === 'string' && entry.login.trim() ? entry.login.trim() : undefined;
    const origin = shareOf(entry.root);
    if (!entry.login || !origin) return { entry, secret: null };
    const old = before ? folderSecrets.get(before.id) : null;
    if (typeof password !== 'string') {
      if (old?.origin === origin) return { entry, secret: undefined };
      throw new SaveError(400, 'mistakes', [{ field: 'password', code: old ? 'again' : 'missing' }]);
    }
    if (password.length > 200 || /[\u0000-\u001f]/.test(password)) throw new SaveError(400, 'mistakes', [{ field: 'password', code: 'invalid' }]);
    return { entry, secret: { origin, password } };
  }
  const folderNow = async (id) => { const x = (await documents.read('locations')).value.find((l) => l.id === id); if (!x) throw notFound(); return x; };
  const storage = [
    read('/api/locations', 'storage.view', async ({ user }) => {
      const { value, version, broken } = await documents.read('locations');
      const { storage: s } = statusFor(user, c.getState());
      const states = new Map(s.locations.map((l) => [l.id, l]));
      await folderSecrets.load();
      return { version, broken, folders: value.map((l) => ({ ...l, ...(l.login ? { hasPassword: folderSecrets.get(l.id)?.origin === shareOf(l.root) } : {}), status: states.get(l.id) ?? null })), waiting: s.waiting, quarantine: s.quarantine, problems: s.problems };
    }),
    read('/api/locations/contents', 'storage.manage', async ({ query }) => {
      const { id } = await folderNow(query.id);
      const [files, { value }] = await Promise.all([db.recordings.countDocuments({ locationId: id, state: 'stored' }), documents.read('cameras')]);
      return { files, cameras: value.filter((x) => x.location === id).length };
    }),
    change('/api/locations/save', 'storage.manage', async ({ folder, version, password }, who) => {
      if (typeof folder !== 'object' || folder === null) throw new SaveError(400, 'mistakes', []);
      const id = folder.id ?? randomUUID();
      let index;
      let secret;
      await folderSecrets.load();
      const saved = await naming(() => index, () => documents.save('locations', version, (list) => {
        const before = folder.id ? list.find((l) => l.id === id) : null;
        if (folder.id && !before) throw notFound();
        // There is always exactly one default folder. Another one becomes it by being chosen, not by taking it away here.
        const readOnly = before?.readOnly === true;                // set only by the takeover command, and it stays
        const standard = !readOnly && (folder.default === true || !list.some((l) => !l.readOnly) || before?.default === true);
        if (standard) for (const l of list) l.default = false;
        index = before ? list.indexOf(before) : list.length;
        const apart = loginOf(folder, before, password);
        ({ secret } = apart);
        list[index] = { ...apart.entry, id, default: standard, readOnly: readOnly || undefined };
        return list;
      }, who, () => (secret ? [id] : [])));
      await folderSecrets.change(secret === undefined ? {} : { [id]: secret }, saved.value.map((l) => l.id));
      await accounts.audit({ ...who, action: 'locations-changed', detail: { folder: String(folder.name) } });
      return { id, version: saved.version };
    }),
    change('/api/locations/remove', 'storage.manage', async ({ id, version }, who) => {
      let gone;
      const saved = await documents.save('locations', version, (list) => {
        gone = list.find((l) => l.id === id);
        if (!gone) throw notFound();
        if (gone.default && list.filter((l) => !l.readOnly).length > 1) throw new SaveError(400, 'default-stays');
        return list.filter((l) => l !== gone);
      }, who);
      await folderSecrets.change({}, saved.value.map((l) => l.id));
      await accounts.audit({ ...who, action: 'locations-changed', detail: { folder: gone.name, removed: true } });
    }),
    change('/api/locations/check', 'storage.manage', async ({ root: typed, id, login, password }) => {
      // The same rules as when saving, so that nobody can look around in folders of the computer that could never be used.
      const { value } = await documents.read('locations');
      await folderSecrets.load();
      const { entry: { root, login: user }, secret } = loginOf({ root: typed, login }, value.find((l) => l.id === id), password);
      const others = value.filter((l) => l.id !== id).map((l) => ({ ...l, default: false }));
      let folder;
      try { folder = documents.check('locations', [...others, { id: id ?? randomUUID(), name: 'x', root, login: user, default: true }]).at(-1); } catch (e) {
        if (e instanceof SaveError && e.issues) e.issues = e.issues.filter((i) => i.index === others.length).map(({ field, code }) => ({ field, code }));
        throw e;
      }
      return ask('mover', 'check-folder', { root: folder.root, id: folder.id, readOnly: value.some((l) => l.id === id && l.readOnly), login: user, secret: secret === undefined ? folderSecrets.get(id) : secret }, 70_000);
    }),
    change('/api/locations/adopt', 'storage.manage', async ({ id }, who) => {
      const { name } = await folderNow(id);
      await ask('mover', 'adopt', { id }, 60_000);
      await accounts.audit({ ...who, action: 'folder-taken-over', detail: { folder: name } });
    }),
    change('/api/locations/find', 'storage.manage', async ({ id }, who) => {
      const { name } = await folderNow(id);
      await ask('mover', 'find', { id });
      await accounts.audit({ ...who, action: 'recordings-search', detail: { folder: name } });
    }),
    change('/api/locations/compare', 'storage.manage', async ({ id }) => { await folderNow(id); return ask('mover', 'compare', { id }); }),
    change('/api/locations/confirm-missing', 'storage.manage', async ({ id, token }, who) => {
      const { name } = await folderNow(id);
      const { missing } = await ask('mover', 'confirm-missing', { id, token });
      await accounts.audit({ ...who, action: 'missing-confirmed', detail: { folder: name, files: missing } });
    }),
    ...versions('/api/locations', 'locations', 'storage.view', 'storage.manage'),
  ];
  return [...cameras, ...storage];
}
