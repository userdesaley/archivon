/** An answer that is not what was asked for. `code` is the name of its text. */
export class ApiError extends Error {
  constructor(status, code, waitS) { super(code); this.status = status; this.code = code; this.waitS = waitS; }
}

async function ask(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
  } catch {
    throw new ApiError(0, 'no-connection');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'failed', body.waitS);
  return body;
}
export const get = (url) => ask(url);
export const post = (url, body = {}) => ask(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-archivon': '1' }, body: JSON.stringify(body) });
