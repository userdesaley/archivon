<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Upload } from '@lucide/vue';
import { get, post, upload } from '../lib/api.js';
import { ended, language, linkTo, logoVersion, may, say, setBrand, t } from '../lib/store.js';
import HistoryList from '../parts/HistoryList.vue';

const FIELDS = [['idleHours', 0.25, 720, 'unit.hours'], ['maxDays', 1, 90, 'unit.days'], ['auditDays', 1, 3650, 'unit.days'], ['alertDays', 1, 3650, 'unit.days'], ['liveShare', 10, 95, '%'], ['minFreeGb', 1, 100000, 'GB'], ['checkHours', 0.25, 168, 'unit.hours'], ['missingEntryDays', 0, 3650, 'unit.days']];
const values = ref(null);
const saved = ref({});
const version = ref(null);
const broken = ref(false);
const wrong = ref([]);
const problem = ref(null);
const history = ref(null);
const manage = may('config.manage');
async function load() { try { const r = await get('api/settings'); values.value = { ...r.values }; saved.value = r.values; version.value = r.version; broken.value = r.broken; wrong.value = []; problem.value = null; } catch (e) { ended(e); } }
async function save() {
  const changed = Object.fromEntries(Object.entries(values.value).filter(([k, v]) => v !== saved.value[k]));
  try { await post('api/settings/save', { version: version.value, values: changed }); say('settings.saved'); setTimeout(load, 2500); version.value = (await get('api/settings')).version; saved.value = { ...values.value }; wrong.value = []; problem.value = null; history.value?.load(); } catch (e) {
    if (ended(e)) return;
    wrong.value = (e.issues ?? []).map((i) => i.field);
    problem.value = t(`error.${e.code}`);
  }
}

// --- name and logo
const own = ref(null);
const names = ref({ he: '', en: '' });
const file = ref(null);
const picked = ref(null);
const brandProblem = ref(null);
const shown = computed(() => ({ he: names.value.he.trim() || 'ארכיבון', en: names.value.en.trim() || 'Archivon' })[language.value]);
const picture = computed(() => picked.value?.url ?? `${linkTo('')}logo?v=${logoVersion.value}`);
const take = (r) => { own.value = r.own; names.value = { he: r.own.he, en: r.own.en }; setBrand(r); };
async function loadBrand() { try { take(await get('api/branding')); } catch (e) { ended(e); } }
function pick(e) { const f = e.target.files[0]; e.target.value = ''; if (!f) return; drop(); picked.value = { file: f, url: URL.createObjectURL(f) }; brandProblem.value = null; }
function drop() { if (picked.value) URL.revokeObjectURL(picked.value.url); picked.value = null; }
async function saveBrand() {
  brandProblem.value = null;
  try {
    if (picked.value) { await upload('api/branding/logo', picked.value.file); drop(); }
    take(await post('api/branding/name', names.value));
    say('brand.saved');
  } catch (e) { if (!ended(e)) brandProblem.value = t(`error.${e.code}`); }
}
async function standardLogo() { drop(); try { take(await post('api/branding/standard-logo')); say('brand.saved'); } catch (e) { if (!ended(e)) brandProblem.value = t(`error.${e.code}`); } }
onMounted(() => { load(); loadBrand(); });
onBeforeUnmount(drop);
</script>

<template>
  <h1>{{ t('page.settings') }}</h1>
  <form v-if="own" class="card pad" @submit.prevent="saveBrand">
    <h2>{{ t('brand.title') }}</h2>
    <div class="two">
      <div class="stack">
        <label>{{ t('brand.he') }}<input v-model="names.he" maxlength="30" dir="rtl" placeholder="ארכיבון" :disabled="!manage"></label>
        <label>{{ t('brand.en') }}<input v-model="names.en" maxlength="30" dir="ltr" placeholder="Archivon" :disabled="!manage"></label>
        <p class="soft">{{ t('brand.rules') }}</p>
        <div v-if="manage" class="row">
          <button type="button" @click="file.click()"><Upload :size="18" aria-hidden="true" />{{ t('brand.upload') }}</button>
          <button v-if="own.logo || picked" type="button" @click="standardLogo">{{ t('brand.standard') }}</button>
          <input ref="file" type="file" class="unseen" tabindex="-1" aria-hidden="true" accept=".png,.svg,image/png,image/svg+xml" @change="pick">
        </div>
      </div>
      <div class="previews" :aria-label="t('brand.preview')" role="group">
        <div v-for="theme in ['dark', 'light']" :key="theme" :class="['preview', theme]"><img :src="picture" alt="" width="40" height="40"><bdi>{{ shown }}</bdi></div>
      </div>
    </div>
    <p v-if="brandProblem" class="notice bad" role="alert">{{ brandProblem }}</p>
    <div v-if="manage" class="row"><button type="submit" class="primary">{{ t('action.save') }}</button></div>
  </form>

  <form v-if="values" class="card pad" @submit.prevent="save">
    <h2>{{ t('settings.title') }}</h2>
    <p v-if="broken" class="notice bad">{{ t('error.file-broken') }}</p>
    <div class="fields">
      <label v-for="[k, min, max, unit] in FIELDS" :key="k">{{ t(`setting.${k}`) }} ({{ ['GB', '%'].includes(unit) ? unit : t(unit) }})<input v-model.number="values[k]" type="number" :min="min" :max="max" step="any" required dir="ltr" :disabled="!manage" :aria-invalid="wrong.includes(k)"><span class="soft">{{ t(`setting.${k}.about`) }}</span></label>
      <label>{{ t('setting.logLevel') }}<select v-model="values.logLevel" :disabled="!manage"><option v-for="l in ['error', 'warn', 'info', 'debug']" :key="l" :value="l">{{ t(`level.${l}`) }}</option></select></label>
    </div>
    <label class="check"><input v-model="values.auditPlayback" type="checkbox" :disabled="!manage">{{ t('setting.auditPlayback') }}</label>
    <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
    <div v-if="manage" class="row"><button type="submit" class="primary">{{ t('action.save') }}</button></div>
  </form>
  <HistoryList v-if="version" ref="history" path="api/settings" :version="version" manage="config.manage" fields="setting" @changed="load" />
</template>
