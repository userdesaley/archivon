<script setup>
import { computed, onMounted, ref } from 'vue';
import { FileUp, Plus } from '@lucide/vue';
import { hasSecretPart, isUrlType, shownAddress, takeApart, typeOf, URL_TYPES } from '../../../server/src/shared/camera-address.js';
import { suggestSlug } from '../../../server/src/shared/slug.js';
import { post } from '../lib/api.js';
import { decodeTable } from '../lib/decode.js';
import { LOOK_OF_CAMERA } from '../lib/looks.js';
import { polled } from '../lib/polled.js';
import { ended, go, linkTo, may, number, say, t } from '../lib/store.js';
import FieldLine from '../parts/FieldLine.vue';
import FormDialog from '../parts/FormDialog.vue';
import HistoryList from '../parts/HistoryList.vue';
import StateMark from '../parts/StateMark.vue';

const { data, lost, load } = polled('api/sources');
const manage = may('sources.manage');
const search = ref('');
const group = ref('');
const state = ref('');
const history = ref(null);
const shown = computed(() => (data.value?.cameras ?? []).filter((c) => (!group.value || c.groups.includes(group.value)) && (!state.value || c.status.state === state.value)
  && [c.name, c.slug, shownAddress(c)].some((x) => x.toLowerCase().includes(search.value.trim().toLowerCase()))));
const lookOf = (c) => (lost.value ? 'unknown' : c.status.state);
const refresh = async () => { await load(); history.value?.load(); };

// --- the form
const editing = ref(null);
const form = ref({});
const issues = ref([]);
const version = ref(null);
const tried = ref(null);
const trying = ref(false);
const isNew = computed(() => !form.value.id);
const folderName = computed(() => suggestSlug(form.value.name, data.value?.cameras.map((c) => c.slug)));
const cards = computed(() => (data.value?.cards ?? []).filter((c) => !c.internal || c.address === form.value.networkCard));

const EMPTY = { name: '', slug: '', protocol: 'rtsp', address: '', port: null, networkCard: '', url: '', user: '', transport: 'tcp', anyCertificate: false, preset: 'lan', audio: false, enabled: true, location: '' };
const PROTOCOLS = ['rtsp', 'udp-multicast', 'udp-unicast', 'http', 'hls', 'rtmp'];
/** What the server has: the address without its secret end, and whether there is a password. The password itself never comes here. */
const stored = ref({});
const password = ref('');
const passwordTyped = ref(false);
const byUrl = computed(() => isUrlType(form.value.protocol));
const endIsKept = computed(() => stored.value.secretEnd && form.value.url === stored.value.url);
const secure = computed(() => /^https:/i.test(form.value.url.trim()));

/** Somebody pasted or typed an address. Name and password move into their own fields at once. */
function readUrl() {
  const text = form.value.url.trim();
  const type = typeOf(text);
  if (type && !URL_TYPES[form.value.protocol]?.some((s) => text.toLowerCase().startsWith(`${s}://`))) form.value.protocol = type;
  else if (type === 'hls') form.value.protocol = 'hls';
  if (hasSecretPart(text)) return;                               // the server separates the end; it must arrive there complete
  const parts = takeApart(text);
  form.value.url = parts.url;
  if (parts.user !== undefined) form.value.user = parts.user;
  if (parts.password !== undefined) { password.value = parts.password; passwordTyped.value = true; }
}

function open(c) {
  form.value = c ? { ...EMPTY, ...c, groups: c.groups.join(', '), networkCard: c.networkCard ?? '', location: c.location ?? '', user: c.user ?? '' }
    : { ...EMPTY, groups: data.value.groups.length === 1 ? data.value.groups[0] : '' };
  stored.value = c ? { url: c.url, secretEnd: c.secretEnd === true, hasPassword: c.hasPassword === true } : {};
  password.value = '';
  passwordTyped.value = false;
  version.value = data.value.version;
  issues.value = [];
  tried.value = null;
  editing.value.open();
}
/** What the server gets: no empty fields, and no network card where it has no meaning. */
function camera() {
  const { status: _, hasPassword: __, networkCard, location, groups, slug, address, port, url, user, transport, anyCertificate, secretEnd: ___, ...c } = form.value;
  void _; void __; void ___;
  const how = !byUrl.value ? { address, port } : {
    url: url.trim(), user: user || undefined, ...(endIsKept.value ? { secretEnd: true } : {}),
    ...(c.protocol === 'rtsp' ? { transport } : ['http', 'hls'].includes(c.protocol) ? { anyCertificate: secure.value && anyCertificate } : {}),
  };
  return { ...c, ...how, slug: slug || undefined, location: location || undefined, networkCard: (c.protocol === 'udp-multicast' && networkCard) || undefined, groups: groups.split(',').map((g) => g.trim()).filter(Boolean) };
}
/** Undefined means: keep the one that is stored. A new login without a password means an empty one. */
const newPassword = () => (byUrl.value && form.value.user && (passwordTyped.value || !stored.value.hasPassword) && (passwordTyped.value || isNew.value) ? password.value : undefined);
async function marking(job) { issues.value = []; try { return await job(); } catch (e) { issues.value = e.issues ?? []; throw e; } }
async function save() { await marking(() => post('api/sources/save', { camera: camera(), version: version.value, password: newPassword() })); password.value = ''; say('cameras.saved'); await refresh(); }
async function tryIt() {
  trying.value = true;
  tried.value = null;
  try { tried.value = await marking(() => post('api/sources/try', { camera: camera(), password: newPassword() })); } catch (e) { if (!ended(e)) tried.value = { error: t(`error.${e.code}`) }; }
  trying.value = false;
}

const asked = ref({});
const removing = ref(null);
const restarting = ref(null);
function ask(dialog, c) { asked.value = c; version.value = data.value.version; dialog.open(); }
async function remove() { await post('api/sources/remove', { id: asked.value.id, version: version.value }); editing.value.close(); say('cameras.removed'); await refresh(); }
async function restart() { await post('api/sources/restart', { id: asked.value.id }); say('cameras.restarted'); }

// --- import
const importing = ref(null);
const file = ref(null);
const table = ref(null);
const good = computed(() => table.value?.lines.filter((l) => !l.issues.length).length ?? 0);
let text = '';
async function pick(e) {
  const [f] = e.target.files;
  e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 150_000) throw Object.assign(new Error(), { code: 'csv-long' });
    text = decodeTable(new Uint8Array(await f.arrayBuffer()));
    version.value = data.value.version;
    table.value = await post('api/sources/import', { text, version: version.value });
    importing.value.open();
  } catch (x) { if (!ended(x)) say(`error.${x.code ?? 'failed'}`, true); }
}
async function add() { await post('api/sources/import', { text, version: version.value, add: true }); say('import.done', false, { count: number(good.value) }); await refresh(); }
const wrongText = (i) => { const own = `wrong.camera.${i.field}.${i.code}`; return t(own) === own ? `${i.field}: ${t(`wrong.${i.code}`)}` : t(own); };
onMounted(load);
</script>

<template>
  <div class="row between"><h1>{{ t('page.cameras') }}</h1>
    <div v-if="manage && data" class="row">
      <button type="button" @click="file.click()"><FileUp :size="18" aria-hidden="true" />{{ t('import.button') }}</button>
      <input ref="file" type="file" class="unseen" tabindex="-1" aria-hidden="true" accept=".csv,text/csv" @change="pick">
      <button type="button" class="primary" :disabled="data.broken" @click="open(null)"><Plus :size="18" aria-hidden="true" />{{ t('cameras.add') }}</button>
    </div>
  </div>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <p v-if="data?.broken" class="notice bad" role="alert">{{ t('error.file-broken') }}</p>
  <template v-if="data">
    <div class="card filters">
      <label>{{ t('cameras.search') }}<input v-model="search" type="search" dir="auto"></label>
      <label>{{ t('cameras.group') }}<select v-model="group"><option value="">{{ t('cameras.everyGroup') }}</option><option v-for="g in data.groups" :key="g" :value="g">{{ g }}</option></select></label>
      <label>{{ t('camera.state') }}<select v-model="state"><option value="">{{ t('cameras.everyState') }}</option><option v-for="s in ['healthy', 'degraded', 'unstable', 'offline', 'paused', 'off']" :key="s" :value="s">{{ t(`look.${s}`) }}</option></select></label>
    </div>
    <p v-if="!data.cameras.length" class="soft">{{ t('cameras.empty') }}</p>
    <p v-else-if="!shown.length" class="soft">{{ t('cameras.noMatch') }}</p>
    <table v-else class="card">
      <thead><tr><th scope="col">{{ t('camera.name') }}</th><th scope="col">{{ t('camera.state') }}</th><th scope="col">{{ t('field.address') }}</th><th scope="col">{{ t('field.groups') }}</th><th scope="col"><span class="unseen">{{ t('action.actions') }}</span></th></tr></thead>
      <tbody>
        <tr v-for="c in shown" :key="c.id">
          <th scope="row"><a v-if="may('health.view')" :href="linkTo('camera', { id: c.id })" @click.exact.prevent="go('camera', { id: c.id })"><bdi>{{ c.name }}</bdi></a><bdi v-else>{{ c.name }}</bdi><span class="soft line"><bdi dir="ltr" class="mono">{{ c.slug }}</bdi></span></th>
          <td class="main"><StateMark :look="LOOK_OF_CAMERA[lookOf(c)] ?? 'unknown'" :text="t(`look.${lookOf(c)}`)" /><p v-if="!lost && c.status.cause" class="soft">{{ t(`cause.${c.status.cause}`) }}</p></td>
          <td :data-label="t('field.address')" class="break"><bdi dir="ltr" class="mono">{{ shownAddress(c) }}</bdi></td>
          <td :data-label="t('field.groups')"><bdi>{{ c.groups.join(', ') || '—' }}</bdi></td>
          <td class="main"><div class="row">
            <button v-if="manage" type="button" :disabled="data.broken" @click="open(c)">{{ t('action.change') }}</button>
            <button v-if="may('sources.restart')" type="button" :disabled="!c.enabled" @click="ask(restarting, c)">{{ t('cameras.restart') }}</button>
          </div></td>
        </tr>
      </tbody>
    </table>
    <HistoryList ref="history" path="api/sources" :version="data.version" manage="sources.manage" fields="field" @changed="refresh" />
  </template>

  <FormDialog ref="editing" wide :title="isNew ? t('cameras.add') : `${t('action.change')}: ${form.name}`" :save="save">
    <div class="fields">
      <FieldLine name="name" texts="camera" :issues="issues" :label="t('field.name')"><input v-model="form.name" required maxlength="80" dir="auto"></FieldLine>
      <FieldLine name="slug" texts="camera" :issues="issues" :label="t('field.slug')" :hint="t(isNew ? 'field.slug.new' : 'field.slug.fixed')"><input v-model="form.slug" dir="ltr" maxlength="40" spellcheck="false" autocapitalize="none" :placeholder="folderName" :disabled="!isNew"></FieldLine>
      <FieldLine name="protocol" texts="camera" :issues="issues" :label="t('field.protocol')"><select v-model="form.protocol"><option v-for="p in PROTOCOLS" :key="p" :value="p">{{ t(`protocol.${p}`) }}</option></select></FieldLine>
      <template v-if="byUrl">
        <FieldLine name="url" class="whole" texts="camera" :issues="issues" :label="t('field.url')" :hint="t(endIsKept ? 'field.url.secretEnd' : `field.url.${form.protocol}`)"><input v-model="form.url" required maxlength="900" dir="ltr" spellcheck="false" autocapitalize="none" autocomplete="off" @change="readUrl"></FieldLine>
        <FieldLine name="user" texts="camera" :issues="issues" :label="t('field.user')" :hint="t('field.user.hint')"><input v-model.trim="form.user" maxlength="100" dir="ltr" spellcheck="false" autocapitalize="none" autocomplete="off"></FieldLine>
        <FieldLine v-if="form.user" name="password" texts="camera" :issues="issues" :label="t('field.password')" :hint="isNew ? null : t(stored.hasPassword ? 'field.password.kept' : 'field.password.none')"><input v-model="password" type="password" maxlength="200" dir="ltr" autocomplete="new-password" :placeholder="stored.hasPassword && !passwordTyped ? '••••••••' : ''" @input="passwordTyped = true"></FieldLine>
        <FieldLine v-if="form.protocol === 'rtsp'" name="transport" texts="camera" :issues="issues" :label="t('field.transport')"><select v-model="form.transport"><option value="tcp">{{ t('transport.tcp') }}</option><option value="udp">{{ t('transport.udp') }}</option></select></FieldLine>
      </template>
      <FieldLine v-if="!byUrl" name="address" texts="camera" :issues="issues" :label="t('field.address')" :hint="t(`field.address.${form.protocol}`)"><input v-model.trim="form.address" required dir="ltr" inputmode="decimal" :list="form.protocol === 'udp-unicast' ? 'own-addresses' : undefined"></FieldLine>
      <datalist id="own-addresses"><option v-for="c in data?.cards" :key="c.address" :value="c.address">{{ c.name }}</option></datalist>
      <FieldLine v-if="!byUrl" name="port" texts="camera" :issues="issues" :label="t('field.port')"><input v-model.number="form.port" type="number" min="1" max="65535" required dir="ltr"></FieldLine>
      <FieldLine v-if="form.protocol === 'udp-multicast'" name="networkCard" texts="camera" :issues="issues" :label="t('field.networkCard')" :hint="t('field.networkCard.hint')">
        <select v-model="form.networkCard"><option value="">{{ t('field.networkCard.any') }}</option><option v-for="c in cards" :key="c.address" :value="c.address">{{ c.name }} ({{ c.address }})</option><option v-if="form.networkCard && !cards.some((c) => c.address === form.networkCard)" :value="form.networkCard">{{ form.networkCard }}</option></select>
      </FieldLine>
      <FieldLine name="preset" texts="camera" :issues="issues" :label="t('field.preset')"><select v-model="form.preset"><option value="lan">{{ t('preset.lan') }}</option><option value="wan">{{ t('preset.wan') }}</option></select></FieldLine>
      <FieldLine name="groups" texts="camera" :issues="issues" :label="t('field.groups')" :hint="t('field.groups.hint')"><input v-model="form.groups" dir="auto"></FieldLine>
      <FieldLine v-if="data?.folders.length > 1" name="location" texts="camera" :issues="issues" :label="t('field.location')"><select v-model="form.location"><option value="">{{ t('field.location.default') }}</option><option v-for="f in data.folders" :key="f.id" :value="f.id">{{ f.name }}</option></select></FieldLine>
    </div>
    <div class="row">
      <label class="check"><input v-model="form.enabled" type="checkbox">{{ t('field.enabled') }}</label>
      <label class="check"><input v-model="form.audio" type="checkbox">{{ t('field.audio') }}</label>
    </div>
    <div v-if="byUrl && secure && form.protocol !== 'rtsp'"><label class="check"><input v-model="form.anyCertificate" type="checkbox">{{ t('field.anyCertificate') }}</label><p class="soft">{{ t('field.anyCertificate.about') }}</p></div>
    <p v-if="form.protocol === 'hls'" class="soft">{{ t('hls.note') }}</p>
    <div class="row"><button type="button" :disabled="trying || (byUrl ? !form.url : !form.address || !form.port)" @click="tryIt">{{ t(trying ? 'try.running' : 'try.button') }}</button>
      <button v-if="!isNew" type="button" @click="ask(removing, form)">{{ t('cameras.remove') }}</button></div>
    <div role="status">
      <p v-if="tried?.error" class="notice bad">{{ tried.error }}</p>
      <p v-else-if="tried?.ok" class="notice good">{{ t(tried.known ? 'try.known' : 'try.works') }}
        <bdi v-if="tried.width" dir="ltr" class="mono">{{ tried.width }}×{{ tried.height }} {{ tried.codec?.toUpperCase() }}</bdi>
        <bdi v-if="tried.fps" dir="ltr" class="mono">{{ number(tried.fps) }} fps</bdi>
        <bdi v-if="tried.mbps" dir="ltr" class="mono">{{ number(tried.mbps, 1) }} Mbps</bdi>
        <span v-if="tried.codec && tried.codec !== 'h264'" class="line">{{ t('try.codec') }}</span></p>
      <p v-else-if="tried" class="notice">{{ tried.cause === 'codec' && tried.codec ? t('try.wrongCodec', { codec: tried.codec.toUpperCase() }) : t(`try.${tried.cause ?? 'no-data'}`) }}</p>
    </div>
  </FormDialog>
  <FormDialog ref="removing" danger action="cameras.remove" :title="`${t('cameras.remove')}: ${asked.name}`" :save="remove"><p>{{ t('cameras.removeAsk') }}</p></FormDialog>
  <FormDialog ref="restarting" action="cameras.restart" :title="`${t('cameras.restart')}: ${asked.name}`" :save="restart"><p>{{ t('cameras.restartAsk') }}</p></FormDialog>
  <FormDialog ref="importing" wide action="import.add" :title="t('import.title')" :save="good ? add : () => {}">
    <template v-if="table">
      <p>{{ t('import.count', { good: number(good), all: number(table.lines.length) }) }}</p>
      <p v-if="table.unknownColumns.length" class="notice">{{ t('import.columns') }} <bdi>{{ table.unknownColumns.join(', ') }}</bdi></p>
      <div class="scroll tall" tabindex="0" role="region" :aria-label="t('import.title')"><table class="matrix">
        <thead><tr><th scope="col">{{ t('import.line') }}</th><th scope="col">{{ t('field.name') }}</th><th scope="col">{{ t('field.address') }}</th><th scope="col">{{ t('field.groups') }}</th><th scope="col">{{ t('import.result') }}</th></tr></thead>
        <tbody><tr v-for="l in table.lines" :key="l.line"><td>{{ l.line }}</td><th scope="row"><bdi>{{ l.name }}</bdi><span class="soft line"><bdi dir="ltr" class="mono">{{ l.slug }}</bdi></span></th><td><bdi dir="ltr" class="mono">{{ shownAddress(l) }}</bdi></td><td><bdi>{{ l.groups.join(', ') }}</bdi></td>
          <td><span v-if="!l.issues.length">{{ t('import.ok') }}</span><span v-for="(i, n) in l.issues" :key="n" class="wrong line">{{ wrongText(i) }}</span></td></tr></tbody>
      </table></div>
      <p class="soft">{{ t('import.note') }}</p>
      <p v-if="table.lines.some((l) => l.url)" class="soft">{{ t('import.passwords') }}</p>
    </template>
  </FormDialog>
</template>
