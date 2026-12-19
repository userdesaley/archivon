import { X509Certificate } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { makeAuthority, makeCertificate } from '../shared/certificates.js';
import { writeWhole } from '../shared/write-whole.js';

const DAY = 86_400_000;
const RENEW_DAYS = 60;                                            // for a certificate that Archivon makes itself
export const CERTIFICATE_DIR = 'certificate';

/** Makes the authority and the certificate of this server when they are missing or end soon. Returns their files. */
export async function ownCertificate(dataDir, names, now = Date.now()) {
  const dir = path.join(dataDir, CERTIFICATE_DIR);
  const file = (n) => path.join(dir, n);
  const read = async (n) => { try { return await readFile(file(n), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  await mkdir(dir, { recursive: true });
  const covers = (text) => { try { const x = new X509Certificate(text); return names.every((n) => (isIP(n) ? x.checkIP(n) : x.checkHost(n))) && x.validToDate.getTime() - now > RENEW_DAYS * DAY; } catch { return false; } };
  const files = { cert: file('server.crt'), key: file('server.key') };
  const [cert, key] = [await read('server.crt'), await read('server.key')];
  if (cert && key && covers(cert)) return files;

  let authority = { cert: await read('authority.crt'), key: await read('authority.key') };
  const made = await read('authority-names.json');
  // It may only vouch for the names it was made for. Other names need another one, which people must install again.
  if (!authority.cert || !authority.key || names.some((n) => !JSON.parse(made ?? '[]').includes(n)) || new X509Certificate(authority.cert).validToDate.getTime() - now < 3 * 365 * DAY) {
    authority = makeAuthority({ names, title: `Archivon ${names[0]} ${new Date(now).toISOString().slice(0, 10)}`, now });
    await writeWhole(file('authority.key'), authority.key);
    await writeWhole(file('authority.crt'), authority.cert);
    await writeWhole(file('authority-names.json'), JSON.stringify(names));
  }
  const fresh = makeCertificate({ authority, names, now });
  await writeWhole(files.key, fresh.key);
  await writeWhole(files.cert, fresh.cert);
  return files;
}

/**
 * Archivon for other computers. A bad certificate never stops the rest: on this computer it can still be opened
 * without HTTPS. A new certificate counts within seconds, and the connections that are open stay.
 */
export class HttpsDoor {
  #network; #dataDir; #log; #app; #server = null; #seen = null; #timer = null; #everyMs; #closing = false; #looking = null;
  #state = { validTo: null, problem: null };

  constructor({ network, dataDir, app, log, everyMs = 10_000 }) { this.#network = network; this.#dataDir = dataDir; this.#app = app; this.#log = log; this.#everyMs = everyMs; }

  /** {validTo, problem}. problem: file, invalid, name, ended, port, or null */
  status(now = Date.now()) {
    const { validTo, problem } = this.#state;
    return { validTo, problem: problem ?? (validTo !== null && validTo < now ? 'ended' : null) };
  }

  get port() { return this.#server?.address()?.port ?? null; }

  async start() {
    const look = async () => {
      this.#looking = this.check().catch((e) => this.#log.error(e, 'HTTPS could not be checked'));
      await this.#looking;
      if (!this.#closing) this.#timer = setTimeout(look, this.#everyMs);
    };
    await look();
  }

  async stop() {
    this.#closing = true;
    clearTimeout(this.#timer);
    await this.#looking;                                         // it may be opening the port in this moment
    if (!this.#server?.listening) return;
    const closed = new Promise((resolve) => { this.#server.close(resolve); });
    this.#server.closeAllConnections();
    await closed;
  }

  #trouble(problem, e) {
    if (this.#state.problem !== problem) this.#log.error(e, `HTTPS: ${problem}`);
    this.#state = { ...this.#state, problem };
  }

  async #read() {
    const { certificate } = this.#network;
    const at = (f) => path.resolve(this.#dataDir, f);
    if (certificate === 'own') {
      const files = await ownCertificate(this.#dataDir, this.#network.names);
      return { cert: await readFile(files.cert), key: await readFile(files.key) };
    }
    if (certificate.pfx) return { pfx: await readFile(at(certificate.pfx)), ...(certificate.passphrase === undefined ? {} : { passphrase: certificate.passphrase }) };
    return { cert: await readFile(at(certificate.cert)), key: await readFile(at(certificate.key)) };
  }

  /** Reads the certificate, and uses it when it is new and whole. */
  async check() {
    let files;
    try { files = await this.#read(); } catch (e) { this.#trouble('file', e); return; }
    const seen = Object.values(files).map(String).join();
    if (seen === this.#seen && this.#server?.listening) return;
    const options = { ...files, minVersion: 'TLSv1.3' };
    // Certificate and key are two files. While they are exchanged one after the other, they don't fit for a moment.
    let x;
    try { x = new X509Certificate(tls.createSecureContext(options).context.getCertificate()); } catch (e) { this.#trouble('invalid', e); return; }
    if (this.#server?.listening) this.#server.setSecureContext(options);
    else {
      const server = https.createServer(options, this.#app);
      server.on('tlsClientError', () => {});                     // somebody who doesn't trust it, or no browser at all
      try {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(this.#network.port, this.#network.host, resolve); });
      } catch (e) { this.#trouble(e.code === 'EADDRINUSE' ? 'port' : 'address', e); return; }
      server.on('error', (e) => this.#log.error(e, 'HTTPS'));
      this.#server = server;
      this.#log.info({ host: this.#network.host, port: this.#network.port }, 'listening for other computers');
    }
    this.#seen = seen;
    const missing = this.#network.names.filter((n) => !(isIP(n) ? x.checkIP(n) : x.checkHost(n)));
    this.#state = { validTo: x.validToDate.getTime(), problem: null };
    if (missing.length) this.#trouble('name', new Error(`the certificate is not for ${missing.join(', ')}`));
    this.#log.info({ validTo: x.validToDate.toISOString(), for: x.subjectAltName }, 'certificate in use');
  }
}
