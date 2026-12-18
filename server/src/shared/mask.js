// Removes passwords from anything that is about to be logged.

const HIDDEN = '***';
const SECRET_KEY = /pass(word|wd|phrase)?$|pwd$|secret|token|api[_-]?key|authorization|cookie|credential/i;
// Up to the last "@" of the word, because a password may itself contain "@" or "/".
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s"'<>]*@/gi;
const IN_QUERY = /([?&][^=&\s]*(?:pass|pwd|secret|token|key|auth)[^=&\s]*=)[^&\s"'<>]+/gi;

export const maskText = (s) => s.replace(IN_ADDRESS, `$1${HIDDEN}@`).replace(IN_QUERY, `$1${HIDDEN}`);

export function mask(value, depth = 0) {
  if (typeof value === 'string') return maskText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return '[too deep]';
  if (value instanceof Error) {
    return {
      type: value.name,
      message: maskText(String(value.message)),
      code: value.code,
      stack: maskText(String(value.stack ?? '')),
      ...(value.cause === undefined ? {} : { cause: mask(value.cause, depth + 1) }),
    };
  }
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map((v) => mask(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) =>
    [k, SECRET_KEY.test(k) && v !== null && v !== undefined ? HIDDEN : mask(v, depth + 1)]));
}
