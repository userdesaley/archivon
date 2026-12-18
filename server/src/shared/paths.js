import { readFileSync } from 'node:fs';
import path from 'node:path';

// The technical name. It never changes, whatever name the administrator shows on screen.
export const SLUG = 'archivon';

export const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const BRAND_DIR = path.join(ROOT, 'brand');
export const I18N_DIR = path.join(ROOT, 'i18n');
export const VERSION = JSON.parse(readFileSync(path.join(ROOT, 'server', 'package.json'), 'utf8')).version;
