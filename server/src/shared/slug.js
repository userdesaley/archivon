const HEBREW = { א: 'a', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'o', ז: 'z', ח: 'h', ט: 't', י: 'i', כ: 'k', ך: 'k', ל: 'l', מ: 'm', ם: 'm', נ: 'n', ן: 'n', ס: 's', ע: 'a', פ: 'p', ף: 'f', צ: 'tz', ץ: 'tz', ק: 'k', ר: 'r', ש: 'sh', ת: 't' };

/** Suggests a folder name for a camera: "שער צפוני" becomes "shar-tzponi". `taken` are the names in use. Runs in browsers too. */
export function suggestSlug(name, taken = []) {
  const plain = [...String(name ?? '').normalize('NFD').toLowerCase()].map((c) => HEBREW[c] ?? c).join('').replace(/[\u0300-\u036f\u0591-\u05c7'"׳״]/g, '');
  const base = plain.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34).replace(/-+$/, '') || 'camera';
  const free = (s) => !taken.includes(s) && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(s);
  if (free(base)) return base;
  for (let n = 2; ; n += 1) if (free(`${base}-${n}`)) return `${base}-${n}`;
}
