import { z } from 'zod';

/** Time without data after which FFmpeg gives up and the camera is tried again. */
export const PRESETS = { lan: { limitS: 5 }, wan: { limitS: 15 } };

// Windows can't have a folder with one of these names.
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

const text = (max) => z.string().trim().min(1).max(max);
const port = z.int().min(1).max(65535);
const ip = z.ipv4({ error: 'must be an address such as 192.0.2.10' });
const isMulticast = (a) => { const first = Number(a.split('.')[0]); return first >= 224 && first <= 239; };

const common = {
  id: z.uuid({ error: 'must be a UUID' }),
  slug: z.string().max(40).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: 'may have only small letters, digits and single hyphens, such as "gate-north"' })
    .refine((s) => !RESERVED.test(s), { error: 'is a name that Windows reserves' }),
  name: text(80),
  audio: z.boolean().default(false),
  enabled: z.boolean().default(true),
  preset: z.enum(Object.keys(PRESETS)).default('lan'),
};
const schema = z.discriminatedUnion('protocol', [
  z.strictObject({
    ...common,
    protocol: z.literal('udp-multicast'),
    address: ip.refine(isMulticast, { error: 'must be a multicast address, from 224.0.0.0 to 239.255.255.255' }), // clean-ok: the general multicast range
    port,
    networkCard: ip.optional(),                                  // the address of the card that receives the stream
  }),
  z.strictObject({
    ...common,
    protocol: z.literal('udp-unicast'),
    address: ip.refine((a) => !isMulticast(a), { error: "must be this computer's own address, to which the camera sends" }),
    port,
  }),
]);

/** Mistakes in the camera file. `lines` names the camera and the field of each one. */
export class SourcesError extends Error {
  constructor(lines) { super(`The camera file has a mistake:\n${lines.map((l) => `  ${l}`).join('\n')}`); this.lines = lines; }
}

const label = (raw, i) => `camera ${i + 1}${typeof raw?.slug === 'string' ? ` (${raw.slug.slice(0, 40)})` : ''}`;

/** Reads the camera file. `before` is the list in use, because a slug may never change. */
export function parseSources(json, before = []) {
  let raw;
  try {
    raw = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new SourcesError([`not valid JSON: ${e.message}`]);
  }
  if (!Array.isArray(raw)) throw new SourcesError(['must be a list: [ … ]']);
  const lines = [];
  const list = [];
  raw.forEach((item, i) => {
    const r = schema.safeParse(item);
    if (r.success) list.push(r.data);
    else for (const issue of r.error.issues) lines.push(`${label(item, i)}: ${[...issue.path, ...(issue.keys ?? [])].join('.') || 'entry'}: ${issue.message}`);
  });
  if (lines.length) throw new SourcesError(lines);

  const seen = new Map();
  list.forEach((s, i) => {
    for (const [what, key] of [['id', s.id.toLowerCase()], ['slug', s.slug], ['address and port', `${s.address}:${s.port}`]]) {
      const other = seen.get(`${what} ${key}`);
      if (other !== undefined) lines.push(`${label(s, i)}: ${what}: already used by ${label(list[other], other)}`);
      else seen.set(`${what} ${key}`, i);
    }
    const old = before.find((b) => b.id === s.id);
    if (old && old.slug !== s.slug) lines.push(`${label(s, i)}: slug: can't change, because the recordings are in the folder "${old.slug}"`);
  });
  if (lines.length) throw new SourcesError(lines);
  return list;
}
