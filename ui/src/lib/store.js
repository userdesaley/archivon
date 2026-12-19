import { computed, reactive, ref, watchEffect } from 'vue';
import en from '../../../i18n/en.json';
import he from '../../../i18n/he.json';
import { get, post } from './api.js';

const TEXTS = { he, en };
const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage may be turned off */ } };

// --- language, theme and product name

export const language = ref(recall('language') === 'en' ? 'en' : 'he');
export const theme = ref(document.documentElement.dataset.theme);
export const brand = ref({});
export const logoVersion = ref('standard');
export function setBrand({ name, logo }) { brand.value = name; logoVersion.value = logo; }
export const productName = computed(() => brand.value[language.value] ?? '');

export function t(key, values = {}) {
  const text = TEXTS[language.value][key] ?? key;
  return text.replace(/\{(\w+)\}/g, (whole, name) => (name === 'name' && values.name === undefined ? productName.value : values[name] ?? whole));
}
export const number = (value, digits = 0) => new Intl.NumberFormat(language.value, { maximumFractionDigits: digits }).format(value);
export function bytes(value) {
  const [unit, size] = value >= 1e12 ? ['TB', 1e12] : value >= 1e9 ? ['GB', 1e9] : ['MB', 1e6];
  return `${number(value / size, value / size < 10 ? 1 : 0)} ${unit}`;
}
export function ago(ms) {
  const f = new Intl.RelativeTimeFormat(language.value, { numeric: 'auto', style: 'short' });
  const s = ms < 2500 ? 0 : Math.round(ms / 1000);
  if (s < 100) return f.format(-s, 'second');
  return s < 5400 ? f.format(-Math.round(s / 60), 'minute') : f.format(-Math.round(s / 3600), 'hour');
}

/** Date and time in Israel, whatever the clock of this computer says. */
export function when(value, time = true) {
  if (!value) return '—';
  const f = new Intl.DateTimeFormat(language.value === 'he' ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : {}) });
  return f.format(new Date(value));
}
/** The built-in roles have names in both languages; the others were named by somebody. */
export const roleName = ({ id, name }) => (['administrator', 'superuser', 'user'].includes(id) ? t(`role.${id}`) : id === 'camera-manager' && name === 'Camera manager' ? t('role.camera-manager') : name);

/** A short message that goes away by itself. */
export const message = ref(null);
let messageTimer;
export function say(text, bad = false, values = {}) { clearTimeout(messageTimer); message.value = { text, bad, values }; messageTimer = setTimeout(() => { message.value = null; }, bad ? 8000 : 4000); }

export function switchLanguage() { language.value = language.value === 'he' ? 'en' : 'he'; remember('language', language.value); }
export function switchTheme() { theme.value = theme.value === 'light' ? 'dark' : 'light'; remember('theme', theme.value); }
watchEffect(() => {
  document.documentElement.lang = language.value;
  document.documentElement.dir = language.value === 'he' ? 'rtl' : 'ltr';
  document.documentElement.dataset.theme = theme.value;
});

// --- who is signed in

export const session = reactive({ user: null, ready: false, problem: null });
export const may = (permission) => session.user?.permissions.includes(permission) ?? false;

/** How many alerts nobody has checked off yet. It is shown in the menu on every page. */
export const unchecked = ref(0);
export async function countAlerts() {
  if (!may('alerts.view')) { unchecked.value = 0; return; }
  try { unchecked.value = (await get('api/alerts/count')).unchecked; } catch (e) { ended(e); }
}

export async function findSession() {
  session.problem = null;
  try {
    const [b, me] = await Promise.all([get('api/brand'), get('api/me').catch((e) => { if (e.status === 401) return { user: null }; throw e; })]);
    setBrand(b);
    session.user = me.user;
  } catch (e) {
    session.problem = e.code;
    if (!brand.value.en) get('api/brand').then(setBrand, () => {});
  }
  session.ready = true;
}
export async function signIn(username, password) {
  session.user = (await post('api/sign-in', { username, password })).user;
  session.problem = null;
}
export async function signOut() { await post('api/sign-out'); session.user = null; }
/** For every screen: the session may have ended meanwhile. Returns true when that was the reason. */
export function ended(e) { if (e.status === 401) session.user = null; return e.status === 401; }

// --- the address of the page

const base = new URL('.', document.baseURI).pathname;
const read = () => ({ page: location.pathname.slice(base.length), query: Object.fromEntries(new URLSearchParams(location.search)) });
export const place = reactive(read());
addEventListener('popstate', () => Object.assign(place, read()));
const address = (page, query = {}) => { const q = new URLSearchParams(query).toString(); return `${base}${page}${q ? `?${q}` : ''}`; };
export const linkTo = (page, query) => address(page, query);
export function go(page, query = {}) { history.pushState(null, '', address(page, query)); Object.assign(place, { page, query }); }
/** Changes the address without a new step for the "back" button. */
export function note(query) { history.replaceState(null, '', address(place.page, query)); }
