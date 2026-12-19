<script setup>
import { computed, onMounted, ref } from 'vue';
import { BellOff, CheckCheck, ChevronDown } from '@lucide/vue';
import { LIMITS, RULES } from '../../../server/src/shared/alert-rules.js';
import { get, post } from '../lib/api.js';
import { polled } from '../lib/polled.js';
import { countAlerts, ended, may, number, say, session, t, when } from '../lib/store.js';
import { momentsOf, nextDate } from '../lib/time.js';
import AlertRow from '../parts/AlertRow.vue';
import FormDialog from '../parts/FormDialog.vue';
import HistoryList from '../parts/HistoryList.vue';

const manage = may('alerts.manage');
const all = session.user.groups === null;
const { data, lost, load } = polled('api/alerts', 5_000);
const busy = ref(false);
const unchecked = computed(() => data.value?.alerts.filter((a) => !a.checked) ?? []);

async function check(ids, checked) {
  busy.value = true;
  try {
    await post('api/alerts/check', { ids, checked });
    await Promise.all([load(), countAlerts(), find()]);
  } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); }
  busy.value = false;
}

// --- pause
const pausing = ref(null);
const pause = ref({ what: 'all', hours: 1 });
const cameras = ref([]);
const groups = computed(() => (all ? [...new Set(cameras.value.flatMap((c) => c.groups))].sort() : session.user.groups));
async function openPause() {
  if (may('sources.view')) { try { cameras.value = (await get('api/sources')).cameras; } catch (e) { if (ended(e)) return; } }
  pause.value = { what: all ? 'all' : groups.value.length ? `group ${groups.value[0]}` : '', hours: 1 };
  pausing.value.open();
}
async function startPause() {
  const [, scope, target] = pause.value.what.match(/^(\w+) ?([^]*)$/);
  await post('api/alerts/pause', { scope, target: target || null, hours: pause.value.hours });
  say('pause.started');
  await load();
}
async function resume(id) { try { await post('api/alerts/resume', { id }); await load(); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }

// --- earlier alerts
const form = ref({ rule: '', from: '', to: '' });
const earlier = ref(null);
const more = ref(false);
async function find(before) {
  const { rule, from, to } = form.value;
  const q = new URLSearchParams({ rule, from: from ? momentsOf(from, '00:00')[0] : '', to: to ? momentsOf(nextDate(to), '00:00')[0] : '', before: before ?? '' });
  try { const r = await get(`api/alerts/earlier?${q}`); earlier.value = before ? [...earlier.value, ...r.alerts] : r.alerts; more.value = r.alerts.length === 100; } catch (e) { ended(e); }
}

// --- rules
const rules = ref(null);
const saved = ref({});
const version = ref(null);
const broken = ref(false);
const wrong = ref([]);
const problem = ref(null);
const history = ref(null);
const mayChange = manage && all;
async function loadRules() {
  try {
    const r = await get('api/alerts/rules');
    saved.value = r.rules; version.value = r.version; broken.value = r.broken; wrong.value = []; problem.value = null;
    rules.value = Object.fromEntries(Object.entries(r.rules).map(([id, v]) => [id, { on: v !== false, value: v === false ? RULES[id].value : v }]));
  } catch (e) { ended(e); }
}
async function saveRules() {
  const now = Object.fromEntries(Object.entries(rules.value).map(([id, r]) => [id, r.on ? r.value : false]));
  try {
    await post('api/alerts/rules/save', { version: version.value, rules: Object.fromEntries(Object.entries(now).filter(([id, v]) => v !== saved.value[id])) });
    say('rules.saved');
    await loadRules();
    history.value?.load();
  } catch (e) { if (!ended(e)) { wrong.value = (e.issues ?? []).map((i) => i.field); problem.value = t(`error.${e.code}`); } }
}
onMounted(() => { load(); find(); loadRules(); });
</script>

<template>
  <div class="row between"><h1>{{ t('page.alerts') }}</h1>
    <div v-if="manage" class="row">
      <button type="button" @click="openPause"><BellOff :size="18" aria-hidden="true" />{{ t('pause.button') }}</button>
      <button type="button" class="primary" :disabled="busy || !unchecked.length" @click="check(unchecked.map((a) => a.id), true)"><CheckCheck :size="18" aria-hidden="true" />{{ t('alerts.checkAll') }}</button>
    </div></div>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <template v-if="data">
    <p v-for="p in data.pauses" :key="p.id" class="notice row between"><span>{{ t(`pause.${p.scope}`) }}{{ p.name ? ' ' : '' }}<bdi v-if="p.name">{{ p.name }}</bdi>. {{ t('pause.until') }} <bdi dir="ltr" class="mono">{{ when(p.until) }}</bdi> (<bdi>{{ p.by }}</bdi>)</span><button v-if="manage" type="button" @click="resume(p.id)">{{ t('pause.end') }}</button></p>
    <section aria-labelledby="a-now"><h2 id="a-now">{{ t('alerts.now') }}</h2>
      <p v-if="!data.alerts.length" class="card pad">{{ t('alerts.none') }}</p>
      <ul v-else class="card alerts"><AlertRow v-for="a in data.alerts" :key="a.id" :alert="a" :check="manage" :busy="busy" @check="check([a.id], $event)" /></ul>
      <p class="soft">{{ t('alerts.about') }}</p></section>
  </template>

  <section aria-labelledby="a-earlier"><h2 id="a-earlier">{{ t('alerts.earlier') }}</h2>
    <form class="card filters" @submit.prevent="find()">
      <label>{{ t('alerts.kind') }}<select v-model="form.rule"><option value="">{{ t('alerts.every') }}</option><option v-for="(_, id) in RULES" :key="id" :value="id">{{ t(`alert.${id}`) }}</option></select></label>
      <label>{{ t('audit.from') }}<input v-model="form.from" type="date"></label>
      <label>{{ t('audit.to') }}<input v-model="form.to" type="date"></label>
      <button type="submit">{{ t('search.submit') }}</button>
    </form>
    <p v-if="earlier && !earlier.length" class="soft">{{ t('alerts.noneFound') }}</p>
    <ul v-else-if="earlier" class="card alerts"><AlertRow v-for="a in earlier" :key="a.id" :alert="a" :check="manage" :busy="busy" @check="check([a.id], $event)" /></ul>
    <button v-if="more" type="button" class="self" @click="find(earlier.at(-1).id)">{{ t('action.more') }}</button></section>

  <details v-if="rules" class="card history"><summary><ChevronDown :size="18" aria-hidden="true" />{{ t('rules.title') }}</summary>
    <form class="stack" @submit.prevent="saveRules">
      <p class="soft">{{ t('rules.about') }}</p>
      <p v-if="broken" class="notice bad">{{ t('error.file-broken') }}</p>
      <div v-for="(r, id) in rules" :key="id" class="rule">
        <label class="check"><input v-model="r.on" type="checkbox" :disabled="!mayChange">{{ t(`alert.${id}`) }} <span class="soft">({{ t(`alert.level.${RULES[id].level}`) }})</span></label>
        <label class="number">{{ t(`rules.${RULES[id].unit}`) }}<input v-model.number="r.value" type="number" step="any" required dir="ltr" :min="LIMITS[RULES[id].unit][0]" :max="LIMITS[RULES[id].unit][1]" :disabled="!mayChange || !r.on" :aria-invalid="wrong.includes(id)"></label>
      </div>
      <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
      <div v-if="mayChange" class="row"><button type="submit" class="primary" :disabled="broken">{{ t('action.save') }}</button></div>
    </form>
  </details>
  <HistoryList v-if="rules" ref="history" path="api/alerts/rules" :version="version" manage="alerts.manage" fields="alert" @changed="loadRules" />

  <FormDialog ref="pausing" action="pause.button" :title="t('pause.title')" :save="startPause">
    <label>{{ t('pause.what') }}<select v-model="pause.what" required>
      <option v-if="all" value="all">{{ t('pause.everything') }}</option>
      <optgroup v-if="groups.length" :label="t('cameras.group')"><option v-for="g in groups" :key="g" :value="`group ${g}`">{{ g }}</option></optgroup>
      <optgroup v-if="cameras.length" :label="t('cameras.title')"><option v-for="c in cameras" :key="c.id" :value="`camera ${c.id}`">{{ c.name }}</option></optgroup>
    </select></label>
    <label>{{ t('pause.long') }}<select v-model="pause.hours"><option v-for="h in [1, 4, 24]" :key="h" :value="h">{{ number(h) }} {{ t(h === 1 ? 'unit.hour' : 'unit.hours') }}</option></select></label>
    <p class="soft">{{ t('pause.about') }}</p>
  </FormDialog>
</template>
