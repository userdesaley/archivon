import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { isDuplicate } from './database.js';
import { Passwords } from './passwords.js';
import { ADMINISTRATOR, FIRST_ROLES, LATER, PERMISSIONS } from './permissions.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FREE_TRIES = 5;                                           // for one user name
const FREE_TRIES_IP = 20;                                       // for one computer, which several people may use
const WINDOW = 15 * MINUTE;
const FIRST_WAIT = MINUTE;
const LONGEST_WAIT = HOUR;
const CACHE_MS = 3_000;                                          // a change by the users command counts after this time
const OFFLINE_MS = 15 * MINUTE;                                  // how long a session stays valid while the database is down
const NAME = /^[\p{L}\p{N}](?:[\p{L}\p{N}._@-]{0,62}[\p{L}\p{N}])?$/u;

/** A mistake of the person who uses it. `code` is also the name of the text on the screen. */
export class AccountError extends Error {
  constructor(code, details = {}) { super(code); this.code = code; Object.assign(this, details); }
}

const sha = (text) => createHash('sha256').update(text).digest('hex');
export const normalName = (name) => String(name).normalize('NFC').trim().toLowerCase();

function checkPassword(password) {
  if (typeof password !== 'string' || [...password].length < 10) throw new AccountError('password-short');
  // bcrypt looks at the first 72 bytes only. Cutting the rest off silently would be a surprise.
  if (Buffer.byteLength(password) > 72) throw new AccountError('password-long');
}

/**
 * Users, roles, sessions and the audit log. Used by the web server and by the users command.
 * Passwords are kept as bcrypt hashes, and sessions as a hash of their key, so the database holds nothing to sign in with.
 */
/** Checks a name and password without a database. */
export function checkNewUser({ username, password }) {
  if (!NAME.test(normalName(username ?? ''))) throw new AccountError('bad-username');
  checkPassword(password ?? '');
}

export class Accounts {
  #db; #rules; #now; #cost; #cache = new Map(); #prepared = null; #noUser = null; #turn = Promise.resolve(); #passwords = new Passwords();

  constructor(db, { now = Date.now, cost = 12, ...rules } = {}) {
    this.#db = db; this.#now = now; this.#cost = cost;
    this.setRules(rules);
  }

  setRules({ idleHours = 12, maxDays = 7, auditDays = 365 }) {
    this.#rules = { idleMs: idleHours * HOUR, maxMs: maxDays * 24 * HOUR, auditMs: auditDays * 24 * HOUR };
  }

  #prepare() {
    this.#prepared ??= (async () => {
      await this.#db.users.createIndex({ username: 1 }, { unique: true });
      await this.#db.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await this.#db.sessions.createIndex({ userId: 1 });
      await this.#db.audit.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await this.#db.audit.createIndex({ at: -1 });
      await this.#db.throttle.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      for (const { _id, ...role } of FIRST_ROLES) {
        await this.#db.roles.updateOne({ _id }, _id === ADMINISTRATOR ? { $set: role } : { $setOnInsert: { ...role, knows: Object.keys(LATER) } }, { upsert: true });
      }
      for (const [fresh, before] of Object.entries(LATER)) {
        await this.#db.roles.updateMany({ knows: { $ne: fresh }, permissions: before }, { $addToSet: { permissions: fresh, knows: fresh } });
        await this.#db.roles.updateMany({ knows: { $ne: fresh } }, { $addToSet: { knows: fresh } });
      }
    })().catch((e) => { this.#prepared = null; throw e; });
    return this.#prepared;
  }

  // --- signing in

  /**
   * Checks of passwords run one after another. Otherwise many people who sign in at the same moment, all with the
   * right password, would look like somebody who is guessing. It costs nothing, because they share one thread anyway.
   */
  #inTurn(job) {
    const result = this.#turn.then(job);
    this.#turn = result.catch(() => {});
    return result;
  }

  /** Returns {token, user}. The same answer for an unknown name and a wrong password. */
  signIn(who) { return this.#inTurn(() => this.#signIn(who)); }

  async #signIn({ username, password, ip }) {
    if (typeof username !== 'string' || typeof password !== 'string') throw new AccountError('wrong-login');
    await this.#prepare();
    const name = normalName(username);
    const keys = [[`user:${sha(name)}`, FREE_TRIES], [`ip:${ip}`, FREE_TRIES_IP]];
    const waitMs = await this.#count(keys);
    if (waitMs > 0) {
      await this.audit({ action: 'sign-in-blocked', username: name.slice(0, 64), ip });
      throw new AccountError('too-many-tries', { waitS: Math.ceil(waitMs / 1000) });
    }
    const user = await this.#db.users.findOne({ username: name });
    // An unknown name takes as long as a known one, so the time gives nothing away.
    this.#noUser ??= this.#passwords.hash(randomBytes(16).toString('hex'), this.#cost);
    const right = await this.#passwords.compare(password, user?.hash ?? await this.#noUser);
    if (!user || !right || user.disabled) {
      await this.audit({ action: 'sign-in-failed', username: name.slice(0, 64), ip });
      throw new AccountError('wrong-login');
    }
    await this.#uncount(keys);
    const token = randomBytes(32).toString('base64url');
    const now = this.#now();
    await this.#db.sessions.insertOne({ _id: sha(token), userId: user._id, createdAt: new Date(now), usedAt: new Date(now), expiresAt: new Date(now + this.#rules.idleMs), ip });
    await this.audit({ action: 'sign-in', userId: user._id, username: user.username, ip });
    return { token, user: await this.session(token) };
  }

  /**
   * Counts a try before the password is looked at, in one step, so that many tries at the same moment don't slip through.
   * Returns how long to wait, or 0 when the try may go on.
   */
  async #count(keys) {
    const now = this.#now();
    const at = new Date(now);
    let waitMs = 0;
    for (const [_id, free] of keys) {
      const recent = { $gt: ['$last', { $subtract: [at, { $max: [WINDOW, { $multiply: [2, { $ifNull: ['$waitMs', 0] }] }] }] }] };
      try {
        await this.#db.throttle.updateOne({ _id, until: { $not: { $gt: at } } }, [
          { $set: { tries: { $cond: [recent, { $add: ['$tries', 1] }, 1] } } },
          { $set: { waitMs: { $cond: [{ $gte: ['$tries', free] }, { $min: [LONGEST_WAIT, { $multiply: [FIRST_WAIT, { $pow: [2, { $min: [20, { $subtract: ['$tries', free] }] }] }] }] }, 0] } } },
          { $set: { last: at, until: { $add: [at, '$waitMs'] }, expiresAt: new Date(now + 24 * HOUR) } },
        ], { upsert: true });
      } catch (e) {
        if (!isDuplicate(e)) throw e;                            // the entry exists, but its waiting time is not over
        const t = await this.#db.throttle.findOne({ _id });
        waitMs = Math.max(waitMs, (t?.until.getTime() ?? now) - now);
      }
    }
    return waitMs;
  }

  /** The password was right, so this try does not count. */
  async #uncount([[user], ...others]) {
    await this.#db.throttle.deleteOne({ _id: user });
    for (const [_id] of others) await this.#db.throttle.updateOne({ _id }, { $inc: { tries: -1 }, $set: { until: new Date(this.#now()), waitMs: 0 } });
  }

  /** The signed-in user {id, username, name, role, permissions, groups}, or null. */
  async session(token) {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return null;
    const id = sha(token);
    const now = this.#now();
    const cached = this.#cache.get(id);
    if (cached && now - cached.at < CACHE_MS) return cached.user;
    let user;
    try {
      user = await this.#findSession(id, now);
    } catch (e) {
      // The status page must work while the database is down, but nobody can sign in anew.
      if (cached?.user && now - cached.at < OFFLINE_MS) return cached.user;
      throw e;
    }
    if (this.#cache.size > 5_000) this.#cache.clear();
    if (user) this.#cache.set(id, { at: now, user }); else this.#cache.delete(id);
    return user;
  }

  async #findSession(id, now) {
    const s = await this.#db.sessions.findOne({ _id: id });
    const { idleMs, maxMs } = this.#rules;
    if (!s || now - s.usedAt.getTime() >= idleMs || now - s.createdAt.getTime() >= maxMs) return null;
    const user = await this.#db.users.findOne({ _id: s.userId });
    if (!user || user.disabled) return null;
    const role = await this.#db.roles.findOne({ _id: user.role });
    if (!role) return null;
    if (now - s.usedAt.getTime() > MINUTE) {
      await this.#db.sessions.updateOne({ _id: id }, { $set: { usedAt: new Date(now), expiresAt: new Date(Math.min(now + idleMs, s.createdAt.getTime() + maxMs)) } });
    }
    return { id: user._id, username: user.username, name: user.name, role: role._id, permissions: role.permissions, groups: role.groups, until: s.createdAt.getTime() + maxMs, ...(user.mustChange ? { mustChange: true } : {}) };
  }

  async signOut(token, ip) {
    const user = await this.session(token);
    this.#cache.delete(sha(token));
    await this.#db.sessions.deleteOne({ _id: sha(token) });
    if (user) await this.audit({ action: 'sign-out', userId: user.id, username: user.username, ip });
  }

  async #endSessions(userId) {
    await this.#db.sessions.deleteMany({ userId });
    for (const [k, c] of this.#cache) if (c.user.id === userId) this.#cache.delete(k);
  }

  // --- users

  /**
   * Who asks decides what is possible. `by.actor` is the signed-in user; the users command has none and may do everything.
   * Nobody can give, or act on, more than they have themselves, and only administrators deal with administrators.
   */
  #mayGive(by, role) {
    const a = by?.actor;
    if (!a || a.role === ADMINISTRATOR) return;
    const more = role._id === ADMINISTRATOR || role.permissions.some((p) => !a.permissions.includes(p))
      || (a.groups !== null && (role.groups === null || role.groups.some((g) => !a.groups.includes(g))));
    if (more) throw new AccountError('more-than-own');
  }

  async #mayChange(by, user) {
    this.#mayGive(by, await this.#db.roles.findOne({ _id: user.role }) ?? { _id: ADMINISTRATOR });
  }

  async users() {
    await this.#prepare();
    return this.#db.users.find({}, { projection: { hash: 0 } }).sort({ username: 1 }).toArray();
  }

  async roles() { await this.#prepare(); return this.#db.roles.find().toArray(); }

  async #user(username) {
    await this.#prepare();
    const user = await this.#db.users.findOne({ username: normalName(username) });
    if (!user) throw new AccountError('no-such-user');
    return user;
  }

  async #role(role) {
    const found = typeof role === 'string' ? await this.#db.roles.findOne({ _id: role }) : null;
    if (!found) throw new AccountError('no-such-role');
    return found;
  }

  /** `mustChange`: the password is good for one sign-in, and then the user must choose one. */
  async addUser({ username, name, password, role, mustChange = false }, by) {
    await this.#prepare();
    const normal = normalName(username ?? '');
    if (!NAME.test(normal)) throw new AccountError('bad-username');
    this.#mayGive(by, await this.#role(role));
    checkPassword(password);
    const user = { _id: randomUUID(), username: normal, name: String(name ?? '').trim().slice(0, 80) || normal, role, hash: await this.#passwords.hash(password, this.#cost), disabled: false, createdAt: new Date(this.#now()), ...(mustChange ? { mustChange } : {}) };
    try {
      await this.#db.users.insertOne(user);
    } catch (e) {
      if (isDuplicate(e)) throw new AccountError('username-taken');
      throw e;
    }
    await this.audit({ ...by, action: 'user-added', detail: { user: normal, role } });
  }

  /** Changes role or disabled. At least one active administrator always stays. */
  changeUser(username, change, by) { return this.#inTurn(() => this.#changeUser(username, change, by)); }

  async #changeUser(username, change, by) {
    const user = await this.#user(username);
    await this.#mayChange(by, user);
    if (by?.actor?.id === user._id) throw new AccountError('not-yourself');
    const next = { ...user, ...change };
    if (change.role !== undefined) this.#mayGive(by, await this.#role(change.role));
    const loses = user.role === ADMINISTRATOR && !user.disabled && (next.role !== ADMINISTRATOR || next.disabled);
    if (loses && await this.#db.users.countDocuments({ role: ADMINISTRATOR, disabled: false, _id: { $ne: user._id } }) === 0) throw new AccountError('last-administrator');
    await this.#db.users.updateOne({ _id: user._id }, { $set: { role: next.role, disabled: next.disabled } });
    if (next.disabled) await this.#endSessions(user._id);
    for (const [k, c] of this.#cache) if (c.user.id === user._id) this.#cache.delete(k);
    await this.audit({ ...by, action: 'user-changed', detail: { user: user.username, before: { role: user.role, disabled: user.disabled }, after: { role: next.role, disabled: next.disabled } } });
  }

  async setPassword(username, password, by, { mustChange = false } = {}) {
    const user = await this.#user(username);
    if (by?.actor?.id !== user._id) await this.#mayChange(by, user);
    checkPassword(password);
    await this.#db.users.updateOne({ _id: user._id }, { $set: { hash: await this.#passwords.hash(password, this.#cost), ...(mustChange ? { mustChange } : {}) }, ...(mustChange ? {} : { $unset: { mustChange: '' } }) });
    await this.#endSessions(user._id);
    await this.#db.throttle.deleteOne({ _id: `user:${sha(user.username)}` });
    await this.audit({ ...by, action: 'password-changed', detail: { user: user.username } });
  }

  /** A user changes their own password and must know the old one. Wrong tries count like those at the login. */
  changeOwnPassword(me, change) { return this.#inTurn(() => this.#changeOwnPassword(me, change)); }

  async #changeOwnPassword(me, { before, after, ip }) {
    const waitMs = await this.#count([[`user:${sha(me.username)}`, FREE_TRIES]]);
    if (waitMs > 0) throw new AccountError('too-many-tries', { waitS: Math.ceil(waitMs / 1000) });
    const user = await this.#user(me.username);
    if (!await this.#passwords.compare(String(before ?? ''), user.hash)) throw new AccountError('wrong-password');
    if (after === before) throw new AccountError('password-same');
    await this.setPassword(me.username, after, { userId: me.id, username: me.username, ip });
  }

  async endSessionsOf(username, by) {
    const user = await this.#user(username);
    await this.#mayChange(by, user);
    await this.#endSessions(user._id);
    await this.audit({ ...by, action: 'sessions-ended', detail: { user: user.username } });
  }

  // --- users of the old system

  /** Why a user of the old system can't be taken over, or null. */
  refusesOld({ username, hash }) {
    if (typeof username !== 'string' || !NAME.test(normalName(username))) return 'the user name is not allowed';
    return typeof hash === 'string' && /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash) ? null : 'the password can not be read';
  }

  hashFits(password, hash) { return this.#passwords.compare(password, hash); }

  async ensureRole(role, by) {
    await this.#prepare();
    if (!await this.#db.roles.findOne({ _id: role.id })) await this.addRole(role, by);
  }

  /** The old password works until the first sign-in. Then a new one must be chosen. */
  async takeOver({ username, name, role, hash }, by) {
    await this.#prepare();
    await this.#role(role);
    const normal = normalName(username);
    await this.#db.users.insertOne({ _id: randomUUID(), username: normal, name: name || normal, role, hash, disabled: false, createdAt: new Date(this.#now()), mustChange: true, takeover: true });
    await this.audit({ ...by, action: 'user-added', detail: { user: normal, role, takeover: true } });
  }

  /** Removes the users that were taken over and have not chosen a password of their own yet. */
  async undoTakeOver(by) {
    const list = await this.#db.users.find({ takeover: true }).toArray();
    const gone = list.filter((u) => u.mustChange);
    for (const u of gone) {
      await this.#endSessions(u._id);
      await this.#db.users.deleteOne({ _id: u._id });
      await this.audit({ ...by, action: 'user-removed', detail: { user: u.username } });
    }
    return { removed: gone.length, kept: list.filter((u) => !u.mustChange).map((u) => u.username) };
  }

  // --- roles

  #onlyAdministrators(by) { if (by?.actor && by.actor.role !== ADMINISTRATOR) throw new AccountError('not-allowed'); }

  #checkRole({ name, permissions, groups }) {
    const list = (x) => Array.isArray(x) && x.every((y) => typeof y === 'string');
    if (typeof name !== 'string' || !name.trim() || name.length > 60 || !list(permissions) || permissions.some((p) => !PERMISSIONS.includes(p))
      || !(groups === null || (list(groups) && groups.length <= 50 && groups.every((g) => g.trim() && g.length <= 40)))) throw new AccountError('bad-role');
  }

  /** Limits a role to camera groups. null: all cameras. */
  async setGroups(role, groups, by) {
    await this.#prepare();
    await this.changeRole(role, { ...await this.#role(role), groups }, by);
  }

  async changeRole(id, { name, permissions, groups }, by) {
    await this.#prepare();
    this.#onlyAdministrators(by);
    const role = await this.#role(id);
    if (id === ADMINISTRATOR) throw new AccountError('administrator-fixed');
    this.#checkRole({ name, permissions, groups });
    await this.#db.roles.updateOne({ _id: id }, { $set: { name: name.trim(), permissions: PERMISSIONS.filter((p) => permissions.includes(p)), groups } });
    this.#cache.clear();
    await this.audit({ ...by, action: 'role-changed', detail: { role: name, before: { permissions: role.permissions, groups: role.groups }, after: { permissions, groups } } });
  }

  /** Makes a role with chosen permissions. */
  async addRole({ id = randomUUID(), name, permissions, groups = null }, by) {
    await this.#prepare();
    this.#onlyAdministrators(by);
    this.#checkRole({ name, permissions, groups });
    await this.#db.roles.insertOne({ _id: id, name: name.trim(), permissions: PERMISSIONS.filter((p) => permissions.includes(p)), groups, knows: Object.keys(LATER) });
    await this.audit({ ...by, action: 'role-added', detail: { role: name, permissions, groups } });
  }

  async removeRole(id, by) {
    await this.#prepare();
    this.#onlyAdministrators(by);
    const role = await this.#role(id);
    if (FIRST_ROLES.some((r) => r._id === id)) throw new AccountError('role-built-in');
    if (await this.#db.users.countDocuments({ role: id })) throw new AccountError('role-in-use');
    await this.#db.roles.deleteOne({ _id: id });
    await this.audit({ ...by, action: 'role-removed', detail: { role: role.name } });
  }

  // --- audit log

  async audit({ userId, username, ip, action, detail }) {
    const now = this.#now();
    await this.#db.audit.insertOne({ at: new Date(now), action, ...(userId ? { userId } : {}), username: username ?? null, ip: ip ?? null, ...(detail ? { detail } : {}), expiresAt: new Date(now + this.#rules.auditMs) });
  }

  /** Entries of the audit log, newest first. `before` is the id of the last one that was shown. */
  async findAudit({ who, action, from, to, before }) {
    await this.#prepare();
    const q = {};
    if (who) q.username = normalName(who);
    if (action) q.action = String(action);
    if (from || to) q.at = { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lt: new Date(to) } : {}) };
    if (/^[0-9a-f]{24}$/.test(before ?? '')) q._id = { $lt: new ObjectId(before) };
    const list = await this.#db.audit.find(q, { projection: { expiresAt: 0, userId: 0 } }).sort({ _id: -1 }).limit(100).toArray();
    return list.map(({ _id, ...e }) => ({ id: _id.toHexString(), ...e }));
  }

  async lastAudit(n = 50) { await this.#prepare(); return this.#db.audit.find().sort({ at: -1 }).limit(n).toArray(); }
}
