/** An answer that is not what was asked for. `code` is the name of its text. */
export class ApiError extends Error {
  constructor(status, code, { waitS, issues } = {}) { super(code); this.status = status; this.code = code; this.waitS = waitS; this.issues = issues; }
}

async function ask(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
  } catch {
    throw new ApiError(0, 'no-connection');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'failed', body);
  return body;
}
export const get = (url) => ask(url);
/** Sends a file as it is. */
export const upload = (url, file) => ask(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-archivon': '1' }, body: file });
export const post = (url, body = {}) => ask(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify(body) });
