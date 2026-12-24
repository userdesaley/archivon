<script setup>
import { onMounted, ref } from 'vue';
import { get } from '../lib/api.js';
import { momentsOf, nextDate } from '../lib/time.js';
import { ended, t, when } from '../lib/store.js';

const ACTIONS = ['sign-in', 'sign-in-failed', 'sign-in-blocked', 'sign-out', 'live', 'playback', 'user-added', 'user-changed', 'password-changed', 'sessions-ended', 'role-added', 'role-changed', 'role-removed', 'settings-changed', 'brand-changed', 'cameras-changed', 'cameras-brought-back', 'locations-changed', 'locations-brought-back', 'settings-brought-back', 'camera-restarted', 'part-restarted', 'missing-confirmed', 'folder-taken-over', 'recordings-search', 'recordings-deleted', 'recordings-cleaned', 'deletion-changed', 'deletion-went-on', 'alerts-changed', 'alerts-brought-back', 'alerts-paused', 'alerts-resumed', 'report-downloaded'];
const entries = ref(null);
const more = ref(false);
const form = ref({ who: '', action: '', from: '', to: '' });
async function load(before) {
  const { who, action, from, to } = form.value;
  const q = new URLSearchParams({ who, action, from: from ? momentsOf(from, '00:00')[0] : '', to: to ? momentsOf(nextDate(to), '00:00')[0] : '', ...(before ? { before } : {}) });
  try { const r = await get(`api/audit?${q}`); entries.value = before ? [...entries.value, ...r.entries] : r.entries; more.value = r.entries.length === 100; } catch (e) { ended(e); }
}
onMounted(() => load());
const known = (...keys) => keys.find((k) => t(k) !== k);
/** The details in the language of the screen, as far as their names are known. */
function words(d) {
  const label = (k) => { const key = known(`detail.${k}`, `setting.${k}`); return key ? t(key) : k; };
  const one = (v) => {
    if (v === null) return '—';
    if (typeof v === 'boolean') return t(v ? 'value.yes' : 'value.no');
    if (Array.isArray(v)) return v.map(one).join(', ') || '—';
    if (typeof v === 'object') return list(v).join(', ');
    if (/^\d{4}-\d\d-\d\dT/.test(v)) return when(v);
    const key = typeof v === 'string' && known(`role.${v}`, `permission.${v}`, `part.${v}`);
    return key ? t(key) : String(v);
  };
  const list = (o) => Object.entries(o).filter(([k]) => !['cameraId', 'change'].includes(k)).map(([k, v]) => `${label(k)}: ${one(v)}`);
  return list(d ?? {});
}
</script>

<template>
  <h1>{{ t('page.audit') }}</h1>
  <form class="card filters" @submit.prevent="load()">
    <label>{{ t('login.username') }}<input v-model="form.who" dir="auto"></label>
    <label>{{ t('audit.action') }}<select v-model="form.action"><option value="">{{ t('audit.every') }}</option><option v-for="a in ACTIONS" :key="a" :value="a">{{ t(`audit.${a}`) }}</option></select></label>
    <label>{{ t('audit.from') }}<input v-model="form.from" type="date"></label>
    <label>{{ t('audit.to') }}<input v-model="form.to" type="date"></label>
    <button type="submit" class="primary">{{ t('search.submit') }}</button>
  </form>
  <p v-if="entries && !entries.length" class="soft">{{ t('audit.none') }}</p>
  <table v-else-if="entries" class="card">
    <thead><tr><th scope="col">{{ t('audit.time') }}</th><th scope="col">{{ t('login.username') }}</th><th scope="col">{{ t('audit.action') }}</th><th scope="col">{{ t('audit.details') }}</th><th scope="col">{{ t('audit.computer') }}</th></tr></thead>
    <tbody><tr v-for="e in entries" :key="e.id">
      <th scope="row"><bdi dir="ltr" class="mono">{{ when(e.at) }}</bdi></th>
      <td :data-label="t('login.username')"><bdi>{{ e.username ?? t(e.action === 'recordings-cleaned' ? 'audit.byItself' : 'audit.byCommand') }}</bdi></td>
      <td :data-label="t('audit.action')">{{ t(`audit.${e.action}`) }}</td>
      <td :data-label="t('audit.details')" class="soft break"><div><span v-if="!words(e.detail).length">—</span><span v-for="w in words(e.detail)" :key="w" class="line"><bdi>{{ w }}</bdi></span></div></td>
      <td :data-label="t('audit.computer')"><bdi dir="ltr" class="mono">{{ e.ip ?? '—' }}</bdi></td>
    </tr></tbody>
  </table>
  <button v-if="more" type="button" class="self" @click="load(entries.at(-1).id)">{{ t('action.more') }}</button>
</template>
