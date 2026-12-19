import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];

const schema = z.strictObject({
  // A relative path starts at the folder of the settings file.
  dataDir: z.string().min(1),
  web: z.strictObject({
    // Without HTTPS a password could be read on the network, so only this computer may connect.
    host: z.string().refine((h) => LOOPBACK.includes(h), {
      error: `only this computer is allowed until HTTPS can be set up; use ${LOOPBACK[0]}`,
    }),
    port: z.int().min(1).max(65535),
    basePath: z.string().regex(/^\/(?:[\w-]+\/)*$/, { error: 'must start and end with "/", for example "/" or "/nvr/"' }),
  }),
  logs: z.strictObject({
    level: z.enum(['debug', 'info', 'warn', 'error']),
    maxFileMb: z.number().min(0.01).max(1024),
    keepFiles: z.int().min(1).max(1000),
  }),
  // Every value has a default, so a settings file from an earlier version keeps working.
  recorder: z.strictObject({
    // Folder with ffmpeg.exe. null: look in the folders of PATH.
    ffmpegDir: z.string().min(1).nullable().default(null),
    // Recordings are written here first. A network path would stop recording whenever the network does.
    workDir: z.string().min(1).refine((p) => !/^[\\/]{2}/.test(p), { error: 'must be a folder on this computer, not a network path' }).default('work'),
    // Below this, recording pauses until there is space again. Nothing is ever deleted.
    minFreeGb: z.number().min(0).max(100_000).default(5),
  }).prefault({}),
  database: z.strictObject({
    // null: files are recorded, but nothing is entered or moved.
    uri: z.string().regex(/^mongodb(?:\+srv)?:\/\/\S+\/[\w-]+(?:\?\S*)?$/, { error: 'must look like mongodb://127.0.0.1:27017/archivon' }).nullable().default(null),
  }).prefault({}),
  storage: z.strictObject({
    // How often the storage folders are compared with the database.
    checkHours: z.number().min(0.01).max(168).default(6),
    // After this many days the database entry of a missing file is removed. Never a file. 0: keep it.
    missingEntryDays: z.int().min(0).max(3650).default(30),
  }).prefault({}),
  alerts: z.strictObject({
    keepDays: z.int().min(1).max(3650).default(365),
  }).prefault({}),
  access: z.strictObject({
    // A user must sign in again after this many hours without use, and after this many days in any case.
    idleHours: z.number().min(0.1).max(720).default(12),
    maxDays: z.number().min(0.1).max(90).default(7),
    auditDays: z.int().min(1).max(3650).default(365),
    // Note in the audit log who played which camera and time.
    auditPlayback: z.boolean().default(true),
  }).prefault({}),
});

/** A mistake the person running Archivon can fix. Shown without a stack trace. */
export class ConfigError extends Error {}

export function parseConfig(text, file) {
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));               // Notepad may add a mark at the start
  } catch (e) {
    throw new ConfigError(`${file} is not valid JSON: ${e.message}`);
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(file)'}: ${i.message}`);
    throw new ConfigError(`${file} has a mistake:\n${lines.join('\n')}`);
  }
  const config = result.data;
  config.dataDir = path.resolve(path.dirname(file), config.dataDir);
  config.recorder.workDir = path.resolve(config.dataDir, config.recorder.workDir);
  if (config.recorder.workDir.startsWith('\\\\')) {
    throw new ConfigError(`${file} has a mistake:\n  recorder.workDir: must be a folder on this computer, not a network path`);
  }
  return config;
}

export function loadConfig(file) {
  const full = path.resolve(file);
  let text;
  try {
    text = readFileSync(full, 'utf8');
  } catch (e) {
    throw new ConfigError(`The settings file ${full} could not be read (${e.code}).`);
  }
  const config = parseConfig(text, full);
  // The development start uses a database of its own, whatever the settings file says.
  if (process.env.ARCHIVON_DATABASE) config.database.uri = process.env.ARCHIVON_DATABASE;
  return config;
}
