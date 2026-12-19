// Addresses of cameras that are asked for their stream. Runs in browsers too.

/** The types with an address such as rtsp://…, and how their addresses begin. */
export const URL_TYPES = { rtsp: ['rtsp'], http: ['http', 'https'], hls: ['http', 'https'], rtmp: ['rtmp'] };
export const isUrlType = (protocol) => Object.hasOwn(URL_TYPES, protocol);

const SECRET_PART = /[?&;][^=&;]*(?:pass|pwd|pw|token|key|auth|secret|sig|session)[^=&;]*=/i;
// Printable signs without spaces, quotes and others that never belong into an address.
const PLAIN = /^[!#$%&()*+,\-./0-9:;=?@A-Z[\]_a-z~]+$/;
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** {scheme, host, port, end}, or null. `end` is the path with everything after it. */
export function readAddress(text) {
  const m = /^([a-z]+):\/\/(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?([/?].*)?$/i.exec(text);
  if (!m || !PLAIN.test(text) || text.length > 500 || Number(m[3] ?? 1) > 65535 || m[3] === '0') return null;
  return { scheme: m[1].toLowerCase(), host: m[2].toLowerCase(), port: m[3] ?? '', end: m[4] ?? '' };
}

/** Whom a password belongs to. It is never sent to another computer, port or kind of connection. */
export function originOf(url) { const a = readAddress(url); return a && `${a.scheme}://${a.host}${a.port ? `:${a.port}` : ''}`; }
export const hasSecretPart = (url) => SECRET_PART.test(url);

/**
 * Takes a pasted address apart: {url, user, password, end}. Afterwards `url` has nothing secret in it.
 * `end` is only there when the password is somewhere in the end of the address; `url` then stops after the computer.
 */
export function takeApart(text) {
  const raw = String(text ?? '').trim();
  const m = /^([a-z]+:\/\/)([^]*)$/i.exec(raw);
  if (!m) return { url: raw };
  let rest = m[2];
  const result = {};
  const slash = rest.search(/[/?#]/);
  const front = slash < 0 ? rest : rest.slice(0, slash);
  let at = front.lastIndexOf('@');
  // People also paste passwords with "/" or "?" in them. Then the part in front is not a computer.
  if (at < 0 && rest.includes('@') && !/^(?:\[[^\]]*\]|[^:]*)(?::\d*)?$/.test(front)) at = rest.lastIndexOf('@');
  if (at >= 0) {
    const login = rest.slice(0, at);
    const colon = login.indexOf(':');
    result.user = decode(colon < 0 ? login : login.slice(0, colon));
    if (colon >= 0) result.password = decode(login.slice(colon + 1));
    rest = rest.slice(at + 1);
  }
  result.url = m[1].toLowerCase() + rest;
  if (hasSecretPart(result.url)) {
    const a = readAddress(result.url);
    if (a) { result.end = a.end; result.url = `${originOf(result.url)}/`; }
  }
  return result;
}

/** Which type a pasted address probably is, or null. */
export function typeOf(text) {
  const scheme = /^([a-z]+):\/\//i.exec(String(text).trim())?.[1].toLowerCase();
  if (scheme === 'rtsp' || scheme === 'rtmp') return scheme;
  if (scheme === 'http' || scheme === 'https') return /\.m3u8(?:[?#]|$)/i.test(text) ? 'hls' : 'http';
  return null;
}

/** What a person may see of the address of any camera. */
export const shownAddress = (s) => (s.url === undefined ? `${s.address}:${s.port}` : `${s.url}${s.secretEnd ? '•••' : ''}`);
