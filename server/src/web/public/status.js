const $ = (id) => document.getElementById(id);
const REFRESH_MS = 2000;

// The shapes used for health everywhere in the product, so a state never depends on colour alone.
const SHAPES = {
  healthy: ['circle', { cx: 8, cy: 8, r: 6, fill: 'currentColor' }],
  degraded: ['polygon', { points: '8,2 15,14 1,14', fill: 'currentColor' }],
  unstable: ['polyline', { points: '1,10 5,4 9,12 15,5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }],
  offline: ['rect', { x: 2, y: 2, width: 12, height: 12, rx: 2, fill: 'currentColor' }],
  unknown: ['circle', { cx: 8, cy: 8, r: 6, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-dasharray': '3 2' }],
};
const LOOKS = { running: 'healthy', starting: 'unknown', restarting: 'unstable', stopping: 'offline', stopped: 'offline' };

const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage may be turned off */ } };
const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

let language = recall('language') === 'en' ? 'en' : 'he';
let theme = recall('theme');
let texts = null;
let brand = { name: {} };
let last = null;
let lost = false;

const t = (key) => (texts?.[language][key] ?? key).replace('{name}', brand.name[language] ?? '');

function el(tag, text, attrs = {}, ns) {
  const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}
function shape(look) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = el('svg', undefined, { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, ns);
  const [tag, attrs] = SHAPES[look];
  svg.append(el(tag, undefined, attrs, ns));
  return svg;
}
function fact(label, value, unit) {
  const div = el('div');
  const dd = el('dd');
  dd.append(el('bdi', value, { dir: 'ltr' }));
  if (unit) dd.append(` ${unit}`);
  div.append(el('dt', label), dd);
  return div;
}
function card(part) {
  const state = lost ? 'unknown' : part.state;
  const look = LOOKS[state] ?? 'unknown';
  const line = el('p', undefined, { class: 'state', 'data-look': look });
  line.append(shape(look), el('span', t(`state.${state}`)));
  const facts = el('dl');
  facts.append(fact(t('field.process'), lost || part.pid === null ? '—' : String(part.pid)));
  facts.append(fact(t('field.restarts'), lost ? '—' : String(part.restarts)));
  if (!lost && part.nextTryInMs !== null) {
    facts.append(fact(t('field.nextTry'), String(Math.ceil(part.nextTryInMs / 1000)), t('unit.seconds')));
  }
  const item = el('li', undefined, { class: 'part' });
  item.append(el('h2', t(`part.${part.name}`)), el('p', t(`part.${part.name}.about`), { class: 'about' }), line, facts);
  return item;
}

const LOOK_OF_CAMERA = { healthy: 'healthy', degraded: 'degraded', unstable: 'unstable', offline: 'offline', paused: 'offline' };
const COLUMNS = ['name', 'state', 'fps', 'mbps', 'lastData', 'restarts'];

function ago(ms) {
  const f = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  const s = ms < 2500 ? 0 : Math.round(ms / 1000);
  if (s < 100) return f.format(-s, 'second');
  return s < 5400 ? f.format(-Math.round(s / 60), 'minute') : f.format(-Math.round(s / 3600), 'hour');
}
function cameraRow(camera) {
  const look = lost ? 'unknown' : LOOK_OF_CAMERA[camera.state] ?? 'unknown';
  const word = lost ? 'unknown' : camera.state;
  const row = el('tr');
  // The name may be in another language than the page, but it stays on the same side as its heading.
  const title = el('th', undefined, { scope: 'row' });
  title.append(el('bdi', camera.name));
  row.append(title);
  const state = el('td', undefined, { class: 'main' });
  const line = el('p', undefined, { class: 'state', 'data-look': look });
  line.append(shape(look), el('span', t(`look.${word}`)));
  state.append(line);
  if (!lost && camera.cause) state.append(el('p', t(`cause.${camera.cause}`), { class: 'cause' }));
  row.append(state);
  const figure = (value, digits) => (lost || value === null ? '—' : value.toFixed(digits));
  const values = {
    fps: el('bdi', figure(camera.fps, 0), { dir: 'ltr' }),
    mbps: el('bdi', lost || camera.mbps === null ? '—' : `${figure(camera.mbps, 1)} Mbps`, { dir: 'ltr' }),
    lastData: lost || camera.lastDataMs === null ? el('bdi', '—', { dir: 'ltr' }) : el('span', ago(camera.lastDataMs)),
    restarts: el('bdi', figure(camera.restarts, 0), { dir: 'ltr' }),
  };
  for (const [key, value] of Object.entries(values)) {
    const cell = el('td', undefined, { 'data-label': t(`camera.${key}`) });
    cell.append(value);
    row.append(cell);
  }
  return row;
}
const LOOK_OF_FOLDER = { ok: 'healthy', unreachable: 'offline', 'marker-missing': 'offline', 'marker-wrong': 'offline' };
const FOLDER_COLUMNS = ['name', 'state', 'space', 'perDay', 'daysLeft', 'missing'];

const number = (value, digits = 0) => new Intl.NumberFormat(language, { maximumFractionDigits: digits }).format(value);
/** A size with its unit, kept in one piece so that it is not reversed inside Hebrew. */
function bytes(value) {
  const [unit, size] = value >= 1e12 ? ['TB', 1e12] : value >= 1e9 ? ['GB', 1e9] : ['MB', 1e6];
  return el('bdi', `${number(value / size, value / size < 10 ? 1 : 0)} ${unit}`, { dir: 'ltr' });
}
/** A text in which {a}, {b} … are replaced by elements. */
function phrase(key, values) {
  const span = el('span');
  for (const part of t(key).split(/(\{\w+\})/)) span.append(values[part.slice(1, -1)] ?? part);
  return span;
}
function folderRow(folder) {
  const known = !lost && folder.state !== 'unknown';
  const look = !known ? 'unknown' : folder.state === 'ok' && folder.warnings.length ? 'degraded' : LOOK_OF_FOLDER[folder.state];
  const row = el('tr');
  const title = el('th', undefined, { scope: 'row' });
  title.append(el('bdi', folder.name));
  const state = el('td', undefined, { class: 'main' });
  const line = el('p', undefined, { class: 'state', 'data-look': look });
  line.append(shape(look), el('span', t(`folder.${!known ? 'unknown' : look === 'degraded' ? 'warning' : folder.state}`)));
  state.append(line);
  if (known) for (const w of folder.warnings) state.append(el('p', t(`warning.${w}`), { class: 'cause' }));
  if (known && folder.cleanup) {
    const { days, needed, available } = folder.cleanup;
    const text = el('p', undefined, { class: 'cause' });
    text.append(phrase('folder.cleanup', { days: el('bdi', number(days)), needed: bytes(needed), available: bytes(available) }));
    state.append(text);
  }
  const dash = () => el('bdi', '—', { dir: 'ltr' });
  const space = el('div');
  if (known && folder.total !== null) {
    space.append(phrase('folder.free', { free: bytes(folder.free), total: bytes(folder.total) }));
    const bar = el('div', undefined, { class: 'bar', 'aria-hidden': 'true' });
    const used = el('span');
    used.style.width = `${(1 - folder.free / folder.total) * 100}%`;
    bar.append(used);
    space.append(bar);
  } else space.append(dash());
  const measured = known && folder.state === 'ok';
  const values = {
    space,
    perDay: !measured ? dash() : folder.perDay === null ? el('span', t('folder.tooEarly')) : bytes(folder.perDay),
    daysLeft: !measured || folder.daysLeft === null ? dash() : el('bdi', number(folder.daysLeft), { dir: 'ltr' }),
    missing: known ? el('bdi', number(folder.missing), { dir: 'ltr' }) : dash(),
  };
  row.append(title, state);
  for (const [key, value] of Object.entries(values)) {
    const cell = el('td', undefined, { 'data-label': t(`folder.${key}`) });
    cell.append(value);
    row.append(cell);
  }
  return row;
}
function drawStorage() {
  const storage = last?.storage;
  const folders = storage?.locations ?? [];
  setText('storage-title', t('storage.title'));
  setText('no-storage', storage && !folders.length ? t('storage.none') : '');
  $('storage').hidden = !folders.length;
  const head = el('tr');
  head.append(...FOLDER_COLUMNS.map((c) => el('th', t(`folder.${c}`), { scope: 'col' })));
  $('storage-head').replaceChildren(head);
  $('storage-rows').replaceChildren(...folders.map(folderRow));
  const w = lost ? null : storage?.waiting;
  const old = w?.oldestMs > 3_600_000;
  $('waiting').replaceChildren(...(w?.files ? [phrase(old ? 'storage.waitingLong' : 'storage.waiting', { files: el('bdi', number(w.files)), size: bytes(w.bytes), since: ago(w.oldestMs) })] : []));
  $('waiting').className = old ? 'below problem' : 'below';
  $('quarantine').replaceChildren(...(!lost && storage?.quarantine ? [phrase('storage.quarantine', { files: el('bdi', number(storage.quarantine)) })] : []));
}
function drawCameras() {
  const { cameras = [] } = last?.recording ?? {};
  const problems = [...(last?.recording?.problems ?? []), ...(last?.storage?.problems ?? [])];
  setText('cameras-title', t('cameras.title'));
  setText('no-cameras', last && !cameras.length ? t('cameras.none') : '');
  $('cameras').hidden = !cameras.length;
  const head = el('tr');
  head.append(...COLUMNS.map((c) => el('th', t(`camera.${c}`), { scope: 'col' })));
  $('camera-head').replaceChildren(head);
  $('camera-rows').replaceChildren(...cameras.map(cameraRow));
  const texts = lost ? [] : problems.map((p) => t(`problem.${p}`));
  if ([...$('problems').children].map((p) => p.textContent).join('\n') !== texts.join('\n')) {
    $('problems').replaceChildren(...texts.map((x) => el('p', x, { class: 'problem' })));
  }
}

// Writes only real changes, so a screen reader is not interrupted at every refresh.
function setText(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }

function draw() {
  if (!texts) return;
  const name = brand.name[language] ?? '';
  document.documentElement.lang = language;
  document.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
  document.title = `${t('page.title')} – ${name}`;
  setText('brand', name);
  setText('title', t('page.title'));
  setText('intro', lost ? '' : t('page.intro'));
  setText('version-label', t('page.version'));
  setText('version', last?.version ?? '—');
  setText('language', t('action.language'));
  $('language').lang = language === 'he' ? 'en' : 'he';
  setText('lost', lost ? t('connection.lost') : '');
  drawCameras();
  drawStorage();
  $('parts').replaceChildren(...(last?.parts ?? []).map(card));
}
function applyTheme() {
  const light = theme ? theme === 'light' : matchMedia('(prefers-color-scheme: light)').matches;
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  if (texts) $('theme').setAttribute('aria-label', t(light ? 'action.themeDark' : 'action.themeLight'));
}

$('language').addEventListener('click', () => {
  language = language === 'he' ? 'en' : 'he';
  remember('language', language);
  draw();
  applyTheme();
});
$('theme').addEventListener('click', () => {
  theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  remember('theme', theme);
  applyTheme();
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

async function refresh() {
  try {
    if (!texts) {
      const [he, en, b] = await Promise.all([getJson('i18n/he.json'), getJson('i18n/en.json'), getJson('brand.json')]);
      brand = b;
      texts = { he, en };
      applyTheme();
    }
    last = await getJson('health');
    lost = false;
  } catch {
    lost = true;
  }
  draw();
  setTimeout(refresh, REFRESH_MS);
}
applyTheme();
refresh();
