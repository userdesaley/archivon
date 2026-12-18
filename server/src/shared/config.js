import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];

const schema = z.strictObject({
  // A relative path starts at the folder of the settings file.
  dataDir: z.string().min(1),
  web: z.strictObject({
    // There is no login yet, so nobody else on the network may reach this page.
    host: z.string().refine((h) => LOOPBACK.includes(h), {
      error: `only this computer is allowed until login exists; use ${LOOPBACK[0]}`,
    }),
    port: z.int().min(1).max(65535),
    basePath: z.string().regex(/^\/(?:[\w-]+\/)*$/, { error: 'must start and end with "/", for example "/" or "/nvr/"' }),
  }),
  logs: z.strictObject({
    level: z.enum(['debug', 'info', 'warn', 'error']),
    maxFileMb: z.number().min(0.01).max(1024),
    keepFiles: z.int().min(1).max(1000),
  }),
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
  return parseConfig(text, full);
}
