<script setup>
import { computed, onMounted, ref } from 'vue';
import { FolderPlus } from '@lucide/vue';
import { cleanPath, shareOf } from '../../../server/src/shared/network-path.js';
import { get, post } from '../lib/api.js';
import { polled } from '../lib/polled.js';
import { ago, bytes, ended, may, number, say, session, t, when } from '../lib/store.js';
import DeletionCard from '../parts/DeletionCard.vue';
import FieldLine from '../parts/FieldLine.vue';
import FormDialog from '../parts/FormDialog.vue';
import HistoryList from '../parts/HistoryList.vue';
import PhraseText from '../parts/PhraseText.vue';
import StateMark from '../parts/StateMark.vue';

const { data, lost, load } = polled('api/locations');
const manage = may('storage.manage');
const history = ref(null);
const refresh = async () => { await load(); history.value?.load(); };
const stateOf = (f) => (lost.value || !f.status ? 'unknown' : f.status.state);
const lookOf = (f) => { const s = stateOf(f); return s === 'unknown' ? 'unknown' : s !== 'ok' ? 'offline' : f.status.warnings.length ? 'degraded' : 'healthy'; };
const textOf = (f) => (lookOf(f) === 'degraded' ? 'warning' : stateOf(f));
const waiting = computed(() => (!lost.value && data.value?.waiting?.files ? data.value.waiting : null));

const form = ref({});
const issues = ref([]);
const version = ref(null);
const editing = ref(null);
const checked = ref(null);
const checking = ref(false);
function open(f) {
  form.value = f ? { id: f.id, name: f.name, root: f.root, login: f.login ?? '', hasPassword: f.hasPassword === true, default: f.default, cleanupDays: f.cleanupDays ?? '', readOnly: f.readOnly } : { name: '', root: '', login: '', hasPassword: false, default: !data.value.folders.length, cleanupDays: '' };
  password.value = ''; passwordTyped.value = false;
  version.value = data.value.version; issues.value = []; checked.value = null;
  editing.value.open();
}
const password = ref('');
const passwordTyped = ref(false);
const network = computed(() => shareOf(cleanPath(form.value.root ?? '')) !== null);
/** Undefined means: keep the one that is stored. */
const newPassword = () => (network.value && form.value.login && (passwordTyped.value || !form.value.hasPassword) ? password.value : undefined);
const login = () => (network.value && form.value.login) || undefined;
async function marking(job) { issues.value = []; try { return await job(); } catch (e) { issues.value = e.issues ?? []; throw e; } }
async function save() {
  await marking(() => post('api/locations/save', { folder: { ...form.value, hasPassword: undefined, login: login(), readOnly: undefined, cleanupDays: form.value.cleanupDays || undefined }, version: version.value, password: newPassword() }));
  password.value = '';
  say('storage.saved');
  await refresh();
}
async function check() {
  checking.value = true; checked.value = null;
  try {
    const r = await marking(() => post('api/locations/check', { id: form.value.id, root: form.value.root, login: login(), password: newPassword() }));
    // After a change of the path, the marker of the old folder must be there too.
    const text = r.login ?? (form.value.readOnly && r.readable ? 'readable' : r.marker === 'foreign' ? 'foreign' : r.writable ? 'works' : r.exists ? 'noRights' : r.canBeMade ? 'willBeMade' : network.value && !login() ? 'needsLogin' : /^[a-z]:/i.test(form.value.root) && !network.value ? 'notThereLetter' : 'notThere');
    checked.value = { text, good: ['works', 'willBeMade', 'readable'].includes(text), ...r };
  } catch (e) { if (!ended(e)) checked.value = { error: t(`error.${e.code}`) }; }
  checking.value = false;
}

const asked = ref({});
const removing = ref(null);
const confirming = ref(null);
async function askRemove() {
  try { asked.value = { ...form.value, ...await get(`api/locations/contents?id=${form.value.id}`) }; removing.value.open(); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); }
}
async function remove() { await post('api/locations/remove', { id: asked.value.id, version: version.value }); editing.value.close(); say('storage.removed'); await refresh(); }
async function find(f) { try { await post('api/locations/find', { id: f.id }); say('storage.findStarted'); await load(); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
async function compare(f) { try { await post('api/locations/compare', { id: f.id }); say('storage.comparing'); await load(); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
// Deleting has stopped and waits for somebody. First the numbers, then a yes to them.
const mayDelete = may('recordings.delete') && session.user.groups === null;
const ASKS = ['clock', 'new-folder', 'found', 'too-much', 'not-freed'];
const goingOn = ref(null);
async function askGoOn(f) { try { asked.value = { id: f.id, name: f.name, ...await post('api/deletion/stopped', { id: f.id }) }; goingOn.value.open(); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
async function goOn() { await post('api/deletion/go-on', { id: asked.value.id, files: asked.value.files }); say('deletion.goesOn'); await load(); }
const adopting = ref(null);
function askAdopt(f) { asked.value = { id: f.id, name: f.name, root: f.root }; adopting.value.open(); }
async function adopt() { await post('api/locations/adopt', { id: asked.value.id }); say('storage.adopted'); await refresh(); }
function askConfirm(f) { asked.value = { id: f.id, name: f.name, ...f.status.tooMany }; confirming.value.open(); }
async function confirm() { await post('api/locations/confirm-missing', { id: asked.value.id, token: asked.value.token }); say('storage.confirmed'); await load(); }
onMounted(load);
</script>

<template>
  <div class="row between"><h1>{{ t('page.storage') }}</h1><button v-if="manage && data" type="button" class="primary" :disabled="data.broken" @click="open(null)"><FolderPlus :size="18" aria-hidden="true" />{{ t('storage.add') }}</button></div>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <template v-if="data">
    <p v-if="data.broken" class="notice bad" role="alert">{{ t('error.file-broken') }}</p>
    <p v-for="p in lost ? [] : data.problems" :key="p" class="notice" role="status">{{ t(`problem.${p}`) }}</p>
    <p v-if="!data.folders.length" class="soft">{{ t('storage.empty') }}</p>
    <article v-for="f in data.folders" :key="f.id" class="card pad">
      <div class="row between">
        <div><h2><bdi>{{ f.name }}</bdi></h2><p class="soft break"><bdi dir="ltr" class="mono">{{ f.root }}</bdi><span v-if="f.default"> · {{ t('storage.default') }}</span></p><p v-if="f.readOnly" class="soft">{{ t('storage.old') }}</p></div>
        <StateMark :look="lookOf(f)" :text="t(`folder.${textOf(f)}`)" />
      </div>
      <p v-if="stateOf(f).startsWith('marker-')" class="notice">{{ t('storage.adoptWhy') }} <button v-if="manage" type="button" @click="askAdopt(f)">{{ t('storage.adopt') }}</button></p>
      <template v-if="!lost && f.status">
        <p v-for="w in f.status.warnings" :key="w" class="notice">{{ t(`warning.${w}`) }}</p>
        <div v-if="f.status.total !== null"><PhraseText name="folder.free" :values="{ free: bytes(f.status.free), total: bytes(f.status.total) }" /><div class="bar" aria-hidden="true"><span :style="{ width: `${(1 - f.status.free / f.status.total) * 100}%` }"></span></div></div>
        <dl>
          <template v-if="!f.readOnly"><div><dt>{{ t('folder.perDay') }}</dt><dd><bdi v-if="f.status.perDay !== null" dir="ltr" class="mono">{{ bytes(f.status.perDay) }}</bdi><template v-else>{{ t('folder.tooEarly') }}</template></dd></div>
          <div><dt>{{ t('folder.daysLeft') }}</dt><dd><bdi dir="ltr" class="mono">{{ f.status.daysLeft === null ? '—' : number(f.status.daysLeft) }}</bdi></dd></div></template>
          <div><dt>{{ t('folder.missing') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(f.status.missing) }}</bdi></dd></div>
          <div><dt>{{ t('storage.lastCheck') }}</dt><dd>{{ f.status.comparing ? t('storage.running') : f.status.lastCheck ? when(f.status.lastCheck.at) : t('storage.notYet') }}</dd></div>
        </dl>
        <p v-if="f.status.finding" class="notice" role="status">{{ t('storage.finding', { added: number(f.status.finding.added) }) }}</p>
        <p v-else-if="f.status.found" class="soft">{{ t('storage.found', { added: number(f.status.found.added) }) }}</p>
        <p v-if="f.readOnly ? f.status.toCheck !== null : f.status.toCheck" class="soft">{{ f.status.toCheck ? t('storage.toCheck', { files: number(f.status.toCheck) }) : t('storage.allChecked') }}</p>
        <template v-if="f.status.deletion?.on">
          <p v-if="f.status.deletion.why" class="notice bad" role="alert"><strong>{{ t('deletion.stopped') }}</strong> {{ t(`deletion.why.${f.status.deletion.why}`) }} <button v-if="mayDelete && ASKS.includes(f.status.deletion.why)" type="button" @click="askGoOn(f)">{{ t('deletion.askGoOn') }}</button></p>
          <p v-if="f.status.deletion.today" class="soft"><PhraseText name="deletion.today" :values="{ files: number(f.status.deletion.today.files), size: bytes(f.status.deletion.today.bytes) }" /></p>
          <p v-if="f.status.deletion.oldest" class="soft"><PhraseText name="deletion.oldest" :values="{ at: when(f.status.deletion.oldest) }" /></p>
        </template>
        <p v-if="f.status.deletion?.waiting" class="soft">{{ t('deletion.waiting', { files: number(f.status.deletion.waiting) }) }}</p>
        <p v-if="f.status.cleanup && !f.status.deletion?.on" class="soft"><PhraseText name="folder.cleanup" :values="{ days: number(f.status.cleanup.days), needed: bytes(f.status.cleanup.needed), available: bytes(f.status.cleanup.available) }" /></p>
        <p v-if="f.status.lastCheck" class="soft">{{ t('storage.result', { checked: number(f.status.lastCheck.checked), missing: number(f.status.lastCheck.missing), returned: number(f.status.lastCheck.returned), unknown: number(f.status.lastCheck.unknown) }) }}</p>
      </template>
      <div v-if="manage" class="row">
        <button type="button" :disabled="data.broken" @click="open(f)">{{ t('action.change') }}</button>
        <button type="button" :disabled="stateOf(f) !== 'ok' || f.status.comparing" @click="compare(f)">{{ t('storage.compare') }}</button>
        <button v-if="!f.readOnly" type="button" :disabled="stateOf(f) !== 'ok' || !!f.status.finding" @click="find(f)">{{ t('storage.find') }}</button>
        <button v-if="f.status?.tooMany" type="button" :disabled="stateOf(f) !== 'ok'" @click="askConfirm(f)">{{ t('storage.confirm') }}</button>
      </div>
    </article>
    <p v-if="waiting" :class="waiting.oldestMs > 3_600_000 ? 'notice' : 'soft'"><PhraseText :name="waiting.oldestMs > 3_600_000 ? 'storage.waitingLong' : 'storage.waiting'" :values="{ files: number(waiting.files), size: bytes(waiting.bytes), since: ago(waiting.oldestMs) }" /></p>
    <p v-if="!lost && data.quarantine" class="soft"><PhraseText name="storage.quarantine" :values="{ files: number(data.quarantine) }" /></p>
    <DeletionCard @changed="load" />
    <HistoryList ref="history" path="api/locations" :version="data.version" manage="storage.manage" fields="field" @changed="refresh" />
  </template>

  <FormDialog ref="editing" :title="form.id ? `${t('action.change')}: ${form.name}` : t('storage.add')" :save="save">
    <FieldLine name="name" texts="folder" :issues="issues" :label="t('field.name')"><input v-model="form.name" required maxlength="80" dir="auto"></FieldLine>
    <FieldLine name="root" texts="folder" :issues="issues" :label="t('field.root')" :hint="t(form.id ? 'field.root.change' : 'field.root.hint')"><input v-model.trim="form.root" required maxlength="200" dir="ltr" spellcheck="false" autocapitalize="none"></FieldLine>
    <template v-if="network">
      <FieldLine name="login" texts="folder" :issues="issues" :label="t('field.login')" :hint="t('field.login.hint')"><input v-model.trim="form.login" maxlength="200" dir="ltr" autocomplete="off" spellcheck="false" autocapitalize="none"></FieldLine>
      <FieldLine v-if="form.login" name="password" texts="folder" :issues="issues" :label="t('field.sharePassword')" :hint="form.hasPassword ? t('field.password.kept') : null"><input v-model="password" type="password" maxlength="200" dir="ltr" autocomplete="new-password" @input="passwordTyped = true"></FieldLine>
    </template>
    <FieldLine name="cleanupDays" texts="folder" :issues="issues" :label="t('field.cleanupDays')" :hint="t('field.cleanupDays.hint')"><input v-model.number="form.cleanupDays" type="number" min="1" max="3650" dir="ltr"></FieldLine>
    <label v-if="!form.readOnly" class="check"><input v-model="form.default" type="checkbox" :disabled="!data?.folders.length || data.folders.find((f) => f.id === form.id)?.default">{{ t('field.default') }}</label>
    <div class="row"><button type="button" :disabled="checking || !form.root" @click="check">{{ t(checking ? 'check.running' : 'check.button') }}</button><button v-if="form.id" type="button" @click="askRemove">{{ t('storage.remove') }}</button></div>
    <div role="status">
      <p v-if="checked?.error" class="notice bad">{{ checked.error }}</p>
      <p v-else-if="checked" :class="['notice', { good: checked.good }]">{{ t(`check.${checked.text}`) }} <PhraseText v-if="checked.total" name="folder.free" :values="{ free: bytes(checked.free), total: bytes(checked.total) }" /></p>
    </div>
  </FormDialog>
  <FormDialog ref="removing" danger action="storage.remove" :title="`${t('storage.remove')}: ${asked.name}`" :save="remove">
    <p>{{ t('storage.removeAsk') }}</p>
    <p v-if="asked.files" class="notice">{{ t('storage.removeFiles', { files: number(asked.files) }) }}</p>
    <p v-if="asked.cameras" class="notice">{{ t('storage.removeCameras', { cameras: number(asked.cameras) }) }}</p>
  </FormDialog>
  <FormDialog ref="goingOn" :danger="asked.files > 0" action="deletion.goOn" :title="`${t('deletion.title')}: ${asked.name}`" :save="goOn" :blocked="!!asked.away?.length">
    <p v-if="asked.why">{{ t(`deletion.why.${asked.why}`) }}</p>
    <p v-if="asked.away?.length" class="notice bad">{{ t('error.folder-not-ready') }}</p>
    <p v-else-if="asked.files" class="notice bad"><strong><PhraseText name="deletion.preview" :values="{ files: number(asked.files), size: bytes(asked.bytes), until: when(asked.until) }" /></strong></p>
    <p v-else class="notice good">{{ t('deletion.previewNone') }}</p>
    <p class="soft">{{ t('deletion.about') }}</p>
  </FormDialog>
  <FormDialog ref="adopting" action="storage.adopt" :title="`${t('storage.adopt')}: ${asked.name}`" :save="adopt">
    <p class="break"><bdi dir="ltr" class="mono">{{ asked.root }}</bdi></p>
    <p>{{ t('storage.adoptAsk') }}</p>
    <p class="soft">{{ t('storage.adoptNote') }}</p>
  </FormDialog>
  <FormDialog ref="confirming" action="storage.confirm" :title="`${t('storage.confirm')}: ${asked.name}`" :save="confirm">
    <p>{{ t('storage.confirmAsk', { missing: number(asked.missing ?? 0), checked: number(asked.checked ?? 0) }) }}</p>
    <p class="soft">{{ t('storage.confirmNote') }}</p>
  </FormDialog>
</template>
