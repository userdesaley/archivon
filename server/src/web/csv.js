import { typeOf } from '../shared/camera-address.js';

/** Reads a table as Excel saves it: separated by comma, semicolon or tab, with quotes where needed. Returns rows of fields. */
export function readCsv(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const first = clean.split(/\r?\n/, 1)[0];
  const separator = [',', ';', '\t'].map((s) => [first.split(s).length, s]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const end = () => { row.push(field.trim()); field = ''; };
  const endRow = () => { end(); if (row.some(Boolean)) rows.push({ line: start, fields: row }); row = []; };
  for (let i = 0; i < clean.length; i += 1) {
    const c = clean[i];
    if (c === '\n') line += 1;
    if (quoted) {
      if (c !== '"') field += c;
      else if (clean[i + 1] === '"') { field += c; i += 1; } else quoted = false;
    } else if (c === '"' && !field.trim()) { quoted = true; field = ''; } else if (c === separator) end();
    else if (c === '\n') { endRow(); start = line; } else if (c !== '\r') field += c;
  }
  endRow();
  return rows;
}

// Names of the columns, in both languages. The order of the columns does not matter.
const COLUMNS = {
  name: ['name', 'camera', 'שם', 'מצלמה'], slug: ['folder', 'slug', 'תיקייה', 'שם תיקייה'], protocol: ['protocol', 'type', 'פרוטוקול', 'סוג'],
  address: ['address', 'ip', 'url', 'כתובת'], user: ['user', 'user name', 'username', 'משתמש', 'שם משתמש'], password: ['password', 'סיסמה'], transport: ['transport', 'העברה'], port: ['port', 'יציאה', 'פורט'], networkCard: ['network card', 'card', 'כרטיס רשת'],
  groups: ['groups', 'group', 'קבוצות', 'קבוצה'], audio: ['audio', 'sound', 'קול', 'שמע'], enabled: ['enabled', 'active', 'פעיל', 'פעילה'], preset: ['network', 'preset', 'רשת'],
};
const YES = ['yes', 'true', '1', 'כן', 'v'];
const NO = ['no', 'false', '0', 'לא', ''];

/** The cameras in a table: {unknownColumns, missing, cameras: [{line, camera, password}]}. Values that can't be understood stay as they are and fail the usual check. */
export function camerasFrom(text) {
  const [head, ...rows] = readCsv(text);
  const names = (head?.fields ?? []).map((f) => Object.keys(COLUMNS).find((k) => COLUMNS[k].includes(f.toLowerCase())) ?? null);
  const bool = (v, standard) => { const x = v.toLowerCase(); return x === '' ? standard : YES.includes(x) ? true : NO.includes(x) ? false : v; };
  return {
    unknownColumns: (head?.fields ?? []).filter((f, i) => f && !names[i]),
    // Addresses such as rtsp://… have the port in them.
    missing: ['name', 'address', ...(names.includes('address') && rows.every(({ fields }) => typeOf(fields[names.indexOf('address')] ?? '')) ? [] : ['port'])].filter((k) => !names.includes(k)),
    cameras: rows.map(({ line, fields }) => {
      const f = (k) => fields[names.indexOf(k)] ?? '';
      const kind = f('protocol').toLowerCase();
      const common = { name: f('name'), slug: f('slug').toLowerCase(), groups: f('groups').split(/[;,|]/).map((g) => g.trim()).filter(Boolean), audio: bool(f('audio'), false), enabled: bool(f('enabled'), true), ...(f('preset') ? { preset: f('preset').toLowerCase() } : {}) };
      const type = typeOf(f('address'));
      if (type) {
        const protocol = type === 'http' && kind === 'hls' ? 'hls' : type;
        return { line, password: f('password') || (f('user') ? '' : undefined), camera: { ...common, protocol, url: f('address'), ...(f('user') ? { user: f('user') } : {}), ...(protocol === 'rtsp' && f('transport') ? { transport: f('transport').toLowerCase() } : {}) } };
      }
      const first = Number(f('address').split('.')[0]);
      const protocol = /multi/.test(kind) ? 'udp-multicast' : /uni/.test(kind) ? 'udp-unicast' : ['', 'udp'].includes(kind) ? (first >= 224 && first <= 239 ? 'udp-multicast' : 'udp-unicast') : kind;
      return { line, camera: {
        ...common, protocol, address: f('address'), port: /^\d+$/.test(f('port')) ? Number(f('port')) : f('port'),
        ...(f('networkCard') && protocol === 'udp-multicast' ? { networkCard: f('networkCard') } : {}),
      } };
    }),
  };
}
