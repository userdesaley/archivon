import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BRAND_DIR } from '../shared/paths.js';
import { writeWhole } from '../shared/write-whole.js';
import { SaveError } from './documents.js';

const MAX_NAME = 30;
export const MAX_LOGO = 512 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ACTIVE = /<!doctype|<!entity|<\?xml-stylesheet|&#|<\/?(?:\w+:)?(?:script|foreignobject|iframe|object|embed|link|meta|audio|video|handler|set|animate\w*)\b|[\s"'/]on\w+\s*=|@import|javascript:/i;
const refuse = (code) => { throw new SaveError(400, code); };

/** Looks at the content of a logo, never at its name. Returns 'png' or 'svg', or refuses it. */
export function checkLogo(data) {
  if (!data.length || data.length > MAX_LOGO) refuse('logo-size');
  if (data.subarray(0, 8).equals(PNG)) {
    if (data.length < 45 || data.toString('latin1', 12, 16) !== 'IHDR' || data.toString('latin1', data.length - 8, data.length - 4) !== 'IEND') refuse('logo-type');
    const [w, h] = [data.readUInt32BE(16), data.readUInt32BE(20)];
    if (w < 32 || h < 32 || w > 4096 || h > 4096) refuse('logo-dimensions');
    if (Math.abs(w - h) > Math.max(w, h) * 0.1) refuse('logo-square');
    return 'png';
  }
  const text = data.toString('utf8').replace(/^\uFEFF/, '');
  if (text.includes('\uFFFD') || !/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[^]*?-->\s*)*<svg[\s>]/i.test(text) || !/<\/svg>\s*$/i.test(text)) refuse('logo-type');
  // A picture in <img> can't run scripts, so this is a second lock. Entities could hide the words, so they are refused too.
  if (ACTIVE.test(text)) refuse('logo-active');
  for (const [, value] of text.matchAll(/\bhref\s*=\s*["']?\s*([^"'\s>]*)/gi)) if (!/^(?:#|data:image\/(?:png|jpeg);base64,)/i.test(value)) refuse('logo-active');
  for (const [, value] of text.matchAll(/url\(\s*["']?\s*([^)"']*)/gi)) if (!value.startsWith('#')) refuse('logo-active');
  return 'svg';
}

/** The name and logo that everybody sees. They are in the data folder, so the login page shows them without the database. */
export class Brand {
  #dir; #standard; #own = {};

  constructor(dataDir) {
    this.#dir = path.join(dataDir, 'branding');
    this.#standard = JSON.parse(readFileSync(path.join(BRAND_DIR, 'brand.json'), 'utf8')).name;
    try { this.#own = JSON.parse(readFileSync(path.join(this.#dir, 'brand.json'), 'utf8')) ?? {}; } catch { /* there is none, or it is damaged: Archivon */ }
    const { logo } = this.#own;
    if (logo && !(['png', 'svg'].includes(logo.type) && existsSync(path.join(this.#dir, `logo.${logo.type}`)))) delete this.#own.logo;
  }

  get() {
    const { name = {}, logo } = this.#own;
    return { name: { he: name.he || this.#standard.he, en: name.en || this.#standard.en }, own: { he: name.he ?? '', en: name.en ?? '', logo: Boolean(logo) }, logo: logo?.version ?? 'standard' };
  }

  async #save(own) {
    mkdirSync(this.#dir, { recursive: true });
    await writeWhole(path.join(this.#dir, 'brand.json'), `${JSON.stringify(own, null, 2)}\n`);
    this.#own = own;
  }

  async setName({ he, en }) {
    const clean = (s) => {
      const x = String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
      if ([...x].length > MAX_NAME || /[\p{Cc}\p{Cf}]/u.test(x)) refuse('brand-name');
      return x;
    };
    await this.#save({ ...this.#own, name: { he: clean(he), en: clean(en) } });
  }

  async setLogo(data) {
    const type = checkLogo(data);
    mkdirSync(this.#dir, { recursive: true });
    await writeWhole(path.join(this.#dir, `logo.${type}`), data);
    await this.#save({ ...this.#own, logo: { type, version: String(Date.now()) } });
  }

  async standardLogo() { await this.#save({ name: this.#own.name ?? {} }); }

  /** {type, file} of the logo to send */
  logo() {
    const { logo } = this.#own;
    if (!logo) return { type: 'image/svg+xml', file: path.join(BRAND_DIR, 'logo.svg') };
    return { type: logo.type === 'png' ? 'image/png' : 'image/svg+xml', file: path.join(this.#dir, `logo.${logo.type}`) };
  }
}
