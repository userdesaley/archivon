import { z } from 'zod';
import { hasSecretPart, isUrlType, readAddress, URL_TYPES } from '../shared/camera-address.js';
import { readList } from '../shared/list-file.js';
import { PRESETS } from './input.js';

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
  groups: z.array(z.string().trim().min(1).max(40)).max(20).default([]),  // roles can be limited to groups
  legacyIds: z.array(z.string().min(1).max(200)).max(20).optional(),       // its names in the old system, whose recordings belong to it
  location: z.uuid({ error: 'must be the id of a storage folder' }).optional(),  // without it: the default folder
};
/** An address such as rtsp://…. The password is kept elsewhere, so a file with one in it is refused. */
const url = (type) => z.string().refine((u) => !/\/\/[^/?]*@/.test(u) && !hasSecretPart(u), { error: 'must not contain a name or password. Set them on the screen', abort: true })
  .refine((u) => URL_TYPES[type].includes(readAddress(u)?.scheme), { error: `must be a complete address that begins with ${URL_TYPES[type].join(':// or ')}://` });
const asked = (type, more = {}) => z.strictObject({
  ...common, protocol: z.literal(type), url: url(type),
  user: z.string().min(1).max(100).refine((u) => !u.includes(':'), { error: 'must not contain a colon' }).optional(),
  secretEnd: z.literal(true).optional(),                         // the end of the address is secret and kept with the password
  ...more,
});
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
  asked('rtsp', { transport: z.enum(['tcp', 'udp']).default('tcp') }),
  asked('http', { anyCertificate: z.boolean().default(false) }),
  asked('hls', { anyCertificate: z.boolean().default(false) }),
  asked('rtmp'),
]);

/** Reads the camera file. `before` is the list in use, because a slug may never change. */
export function parseSources(json, before = []) {
  const { list, label, mistake, finish } = readList(json, schema, 'camera', (raw) => raw?.slug);
  const seen = new Map();
  list.forEach((s, i) => {
    // Two addresses with a secret end can't be compared, and may be two pictures of one camera.
    const place = !isUrlType(s.protocol) ? ['address and port', `${s.address}:${s.port}`] : s.secretEnd ? ['url', s.id] : ['url', s.url];
    for (const [what, key] of [['id', s.id.toLowerCase()], ['slug', s.slug], place]) {
      const other = seen.get(`${what} ${key}`);
      if (other !== undefined) mistake(i, what === 'address and port' ? 'port' : what, 'duplicate', `${what}: already used by ${label(other)}`);
      else seen.set(`${what} ${key}`, i);
    }
    const old = before.find((b) => b.id === s.id);
    if (old && old.slug !== s.slug) mistake(i, 'slug', 'fixed', `slug: can't change, because the recordings are in the folder "${old.slug}"`);
  });
  return finish();
}
