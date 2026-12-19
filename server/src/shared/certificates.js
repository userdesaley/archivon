// Makes the certificates for an installation whose organisation has none of its own.
import { createHash, createSign, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { isIPv4 } from 'node:net';

const DAY = 86_400_000;

// --- the few pieces of ASN.1 that a certificate needs

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const sequence = (...parts) => tlv(0x30, ...parts);
const octets = (data) => tlv(0x04, data);
const oid = (text) => {
  const [a, b, ...rest] = text.split('.').map(Number);
  return tlv(0x06, Buffer.from([a * 40 + b, ...rest.flatMap((n) => { const out = [n & 127]; for (let x = n >> 7; x > 0; x >>= 7) out.unshift((x & 127) | 128); return out; })]));
};
const OID = { // clean-ok: numbers of certificate fields, no addresses
  commonName: '2.5.4.3', ecdsaSha384: '1.2.840.10045.4.3.3', keyUsage: '2.5.29.15', altNames: '2.5.29.17', basic: '2.5.29.19', constraints: '2.5.29.30', extendedUsage: '2.5.29.37', serverAuth: '1.3.6.1.5.5.7.3.1', subjectId: '2.5.29.14', authorityId: '2.5.29.35', // clean-ok: the same
};
const nameOf = (text) => sequence(tlv(0x31, sequence(oid(OID.commonName), tlv(0x0c, Buffer.from(text)))));
const time = (ms) => tlv(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const extension = (id, value, critical) => sequence(oid(id), ...(critical ? [tlv(0x01, Buffer.from([255]))] : []), octets(value));
const ip = (text) => Buffer.from(text.split('.').map(Number));
const pem = (der) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trim()}\n-----END CERTIFICATE-----\n`; // clean-ok: only the frame of a certificate

function sign({ subject, issuer, publicKey, signer, days, extensions, now }) {
  const algorithm = sequence(oid(OID.ecdsaSha384));
  const body = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.concat([Buffer.from([1]), randomBytes(15)])), algorithm, nameOf(issuer),
    // A clock that is a little wrong on another computer must not make it invalid.
    sequence(time(now - DAY), time(now + days * DAY)), nameOf(subject), publicKey.export({ type: 'spki', format: 'der' }), tlv(0xa3, sequence(...extensions)),
  );
  return pem(sequence(body, algorithm, tlv(0x03, Buffer.from([0]), createSign('sha384').update(body).sign(signer))));
}
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'P-384' });
/** Tells two keys apart. */
const idOf = (publicKey) => createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest().subarray(0, 20);
const keyText = (key) => key.export({ type: 'pkcs8', format: 'pem' });

/**
 * An authority for this one server: {cert, key}. People install `cert` on their computers once.
 * It is limited to the names of this server. So even somebody who steals its key can't pretend to be another website.
 */
export function makeAuthority({ names, title, now = Date.now() }) {
  const { privateKey, publicKey } = newKey();
  const allowed = names.map((n) => sequence(isIPv4(n) ? tlv(0x87, ip(n), Buffer.from([255, 255, 255, 255])) : tlv(0x82, Buffer.from(n))));
  // Without any address in the list, every address would be allowed. The same goes for names.
  if (!names.some(isIPv4)) allowed.push(sequence(tlv(0x87, Buffer.from([127, 0, 0, 1, 255, 255, 255, 255]))));
  if (names.every(isIPv4)) allowed.push(sequence(tlv(0x82, Buffer.from('localhost'))));
  const cert = sign({
    subject: title, issuer: title, publicKey, signer: privateKey, days: 3650, now,
    extensions: [extension(OID.subjectId, octets(idOf(publicKey)), false), extension(OID.basic, sequence(tlv(0x01, Buffer.from([255])), tlv(0x02, Buffer.from([0]))), true), extension(OID.keyUsage, tlv(0x03, Buffer.from([1, 0x06])), true), extension(OID.constraints, sequence(tlv(0xa0, ...allowed)), true)],
  });
  return { cert, key: keyText(privateKey) };
}

/** A certificate for the server, made by this authority: {cert, key}. `cert` has the authority in it too. */
export function makeCertificate({ authority, names, days = 820, now = Date.now() }) {
  const { privateKey, publicKey } = newKey();
  const by = new X509Certificate(authority.cert);
  const issuer = by.subject.replace(/^CN=/, '');
  const cert = sign({
    // Without a name in the list, OpenSSL takes the title for one, and an address there would be refused. A text with a
    // space can't be a name.
    subject: names.find((n) => !isIPv4(n)) ?? 'Archivon server', issuer, publicKey, signer: authority.key, days, now,
    extensions: [
      extension(OID.subjectId, octets(idOf(publicKey)), false), extension(OID.authorityId, sequence(tlv(0x80, idOf(by.publicKey))), false),
      extension(OID.basic, sequence(), true), extension(OID.keyUsage, tlv(0x03, Buffer.from([7, 0x80])), true), extension(OID.extendedUsage, sequence(oid(OID.serverAuth)), false),
      extension(OID.altNames, sequence(...names.map((n) => (isIPv4(n) ? tlv(0x87, ip(n)) : tlv(0x82, Buffer.from(n))))), false),
    ],
  });
  return { cert: cert + authority.cert, key: keyText(privateKey) };
}
