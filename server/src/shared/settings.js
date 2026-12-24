import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * Settings an administrator may change on the screen, and where each one is in the configuration. They are kept in
 * settings.json and count at once. Address, port, database and program folders are not here on purpose: a mistake
 * there could lock everybody out, or let a web user run programs.
 */
export const SETTINGS = {
  idleHours: { at: ['access', 'idleHours'], schema: z.number().min(0.25).max(720) },
  maxDays: { at: ['access', 'maxDays'], schema: z.number().min(1).max(90) },
  auditPlayback: { at: ['access', 'auditPlayback'], schema: z.boolean() },
  auditDays: { at: ['access', 'auditDays'], schema: z.int().min(1).max(3650) },
  liveShare: { at: ['live', 'share'], schema: z.int().min(10).max(95) },
  minFreeGb: { at: ['recorder', 'minFreeGb'], schema: z.number().min(1).max(100_000) },
  checkHours: { at: ['storage', 'checkHours'], schema: z.number().min(0.25).max(168) },
  missingEntryDays: { at: ['storage', 'missingEntryDays'], schema: z.int().min(0).max(3650) },
  alertDays: { at: ['alerts', 'keepDays'], schema: z.int().min(1).max(3650) },
  logLevel: { at: ['logs', 'level'], schema: z.enum(['debug', 'info', 'warn', 'error']) },
};
const schema = z.strictObject(Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.schema.optional()])));

export const settingsOf = (config) => Object.fromEntries(Object.entries(SETTINGS).map(([k, { at: [a, b] }]) => [k, config[a]?.[b]]));

/** Returns {settings} or {issues: [{field, code}]}. */
export function parseSettings(value) {
  const r = schema.safeParse(value);
  return r.success ? { settings: r.data } : { issues: r.error.issues.map((i) => ({ field: String(i.path[0] ?? i.keys?.[0] ?? ''), code: 'invalid' })) };
}

/** Puts the settings into the configuration of this program, now and whenever the file changes. */
export class LiveSettings {
  #config; #base; #file; #log; #onChange; #seen = null; #timer = null;

  constructor({ config, log, onChange = () => {} }) {
    this.#config = config; this.#log = log; this.#onChange = onChange;
    this.#base = settingsOf(config);                             // the values of app.json count where nothing else is set
    this.#file = path.join(config.dataDir, 'settings.json');
  }

  async start(everyMs = 2_000) {
    await this.check();
    this.#timer = setInterval(() => this.check(), everyMs);
    this.#timer.unref();
  }

  stop() { clearInterval(this.#timer); }

  async check() {
    let text = '{}';
    try {
      text = await readFile(this.#file, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') return;                           // it is being written; the next look will find it
    }
    if (text === this.#seen) return;
    this.#seen = text;
    let value = null;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* reported below */ }
    const { settings } = parseSettings(value);
    if (!settings) { this.#log.error('settings.json has a mistake, the settings before it stay in use'); return; }
    for (const [k, { at: [a, b] }] of Object.entries(SETTINGS)) if (this.#config[a]) this.#config[a][b] = settings[k] ?? this.#base[k];
    this.#onChange(this.#config);
  }
}
