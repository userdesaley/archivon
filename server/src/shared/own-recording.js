// Archivon's own files in a storage folder: gate-north/2026-12-18/gate-north_20261218T213000+0200.ts
import { israelTime } from './israel-time.js';

const NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)([+-]\d\d)(\d\d)(?:-\d+)?\.ts$/;
export const CAMERA_FOLDER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const DAY_FOLDER = /^\d{4}-\d\d-\d\d$/;

/** {camera, starts: [the moment in the name]}, or null for another file. The offset in it makes the moment certain. */
export function readOwnName(name) {
  const m = NAME.exec(name);
  if (!m) return null;
  const ms = Date.parse(`${m[2]}-${m[3]}-${m[4]}T${m[5]}:${m[6]}:${m[7]}${m[8]}:${m[9]}`);
  return Number.isNaN(ms) || !name.includes(`_${israelTime(ms).stamp}`) ? null : { camera: m[1], starts: [ms] };
}
