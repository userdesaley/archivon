<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { Download, RefreshCw } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { LOOK_OF_PART } from '../lib/looks.js';
import { polled } from '../lib/polled.js';
import { ended, linkTo, may, number, say, session, t, when } from '../lib/store.js';
import FormDialog from '../parts/FormDialog.vue';
import StateMark from '../parts/StateMark.vue';

const { data, lost, load } = polled('api/diagnostics', 3_000);
onMounted(load);
const VERSIONS = ['archivon', 'node', 'ffmpeg', 'mongodb', 'windows'];

const asked = ref(null);
const dialog = ref(null);
function ask(p) { asked.value = p.name; dialog.value.open(); }
async function restart() { await post('api/diagnostics/restart', { part: asked.value }); say('diagnostics.restarting'); }

const log = ref('');
const lines = ref(null);
const worst = ref('');
const ORDER = ['debug', 'info', 'warn', 'error', 'fatal'];
const shown = computed(() => (lines.value ?? []).filter((l) => !worst.value || ORDER.indexOf(l.level) >= ORDER.indexOf(worst.value)));
const nameOf = (n) => { const key = `part.${n}`; return n.startsWith('source-') ? `${t('camera.name')}: ${n.slice(7)}` : t(key) === key ? n : t(key); };
async function read() { if (!log.value) return; try { lines.value = (await get(`api/diagnostics/log?name=${encodeURIComponent(log.value)}`)).lines; } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
watch(() => data.value?.logs, (names) => { if (!log.value && names?.length) log.value = names.includes('recorder') ? 'recorder' : names[0]; });
watch(log, () => { lines.value = null; read(); });
const more = (l) => Object.entries(l.more).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
</script>

<template>
  <div class="row between"><h1>{{ t('page.diagnostics') }}</h1><a v-if="session.user.groups === null" class="button" :href="`${linkTo('')}api/diagnostics/report`" download><Download :size="18" aria-hidden="true" />{{ t('diagnostics.report') }}</a></div>
  <p v-if="session.user.groups === null" class="soft">{{ t('diagnostics.reportNote') }}</p>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <template v-if="data">
    <section aria-labelledby="g-parts"><h2 id="g-parts">{{ t('parts.title') }}</h2>
      <ul class="parts"><li v-for="p in data.parts" :key="p.name" class="card">
        <h3>{{ t(`part.${p.name}`) }}</h3><p class="soft">{{ t(`part.${p.name}.about`) }}</p>
        <StateMark :look="lost ? 'unknown' : LOOK_OF_PART[p.state] ?? 'unknown'" :text="t(`state.${lost ? 'unknown' : p.state}`)" />
        <dl>
          <div><dt>{{ t('field.process') }}</dt><dd><bdi dir="ltr" class="mono">{{ lost || p.pid === null ? '—' : p.pid }}</bdi></dd></div>
          <div><dt>{{ t('field.restarts') }}</dt><dd><bdi dir="ltr" class="mono">{{ lost ? '—' : number(p.restarts) }}</bdi></dd></div>
          <div v-if="!lost && p.nextTryInMs !== null"><dt>{{ t('field.nextTry') }}</dt><dd>{{ number(Math.ceil(p.nextTryInMs / 1000)) }} {{ t('unit.seconds') }}</dd></div>
        </dl>
        <button v-if="may('system.restart')" type="button" :disabled="lost || p.state !== 'running'" @click="ask(p)">{{ t('cameras.restart') }}</button>
      </li></ul></section>
    <section v-if="data.live" aria-labelledby="g-live"><h2 id="g-live">{{ t('page.live') }}</h2>
      <dl class="card pad tight"><div v-for="k in ['viewers', 'pictures', 'waiting', 'cameras']" :key="k"><dt>{{ t(`liveNow.${k}`) }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.live[k]) }}</bdi></dd></div>
        <template v-if="data.live.viewers">
          <div v-for="(c, i) in data.live.cards.filter((x) => x.sending >= 0.1)" :key="i"><dt>{{ t('liveNow.card') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(c.sending, 1) }} / {{ number(c.mbps) }} Mbps</bdi></dd></div>
          <div v-if="data.live.cpu !== null"><dt>{{ t('liveNow.load') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.live.cpu) }}% / {{ number(data.live.memory) }}%</bdi></dd></div>
          <div><dt>{{ t('liveNow.limit') }}</dt><dd>{{ t(`liveNow.${data.live.limit ?? 'none'}`) }}</dd></div>
        </template></dl></section>
    <section aria-labelledby="g-versions"><h2 id="g-versions">{{ t('diagnostics.versions') }}</h2>
      <dl class="card pad tight"><div v-for="v in VERSIONS" :key="v"><dt>{{ t(`version.${v}`) }}</dt><dd class="break"><bdi dir="ltr" class="mono">{{ data.versions[v] ?? '—' }}</bdi></dd></div>
        <div v-if="data.versions.certificate"><dt>{{ t('version.certificate') }}</dt><dd><bdi v-if="data.versions.certificate.validTo" dir="ltr" class="mono">{{ when(data.versions.certificate.validTo) }}</bdi><StateMark v-if="data.versions.certificate.problem" look="offline" :text="t(`https.${data.versions.certificate.problem}`)" /></dd></div>
        <div v-if="data.versions.backup"><dt>{{ t('version.backup') }}</dt><dd><bdi v-if="!data.versions.backup.never" dir="ltr" class="mono">{{ when(data.versions.backup.lastAt) }}</bdi><span v-else class="soft">{{ t('backup.never') }}</span><StateMark v-if="data.versions.backup.problem" look="degraded" :text="t('backup.failed')" /></dd></div>
        <div><dt>{{ t('version.memory') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.versions.freeMemoryGb, 1) }} / {{ number(data.versions.memoryGb) }} GB</bdi></dd></div></dl></section>
    <section aria-labelledby="g-logs"><h2 id="g-logs">{{ t('diagnostics.logs') }}</h2>
      <div class="card filters">
        <label>{{ t('diagnostics.log') }}<select v-model="log"><option v-for="n in data.logs" :key="n" :value="n">{{ nameOf(n) }}</option></select></label>
        <label>{{ t('diagnostics.level') }}<select v-model="worst"><option value="">{{ t('diagnostics.all') }}</option><option value="warn">{{ t('level.warn') }}</option><option value="error">{{ t('level.error') }}</option></select></label>
        <button type="button" @click="read"><RefreshCw :size="18" aria-hidden="true" />{{ t('diagnostics.refresh') }}</button>
      </div>
      <p v-if="lines && !shown.length" class="soft">{{ t('diagnostics.empty') }}</p>
      <ol v-else-if="lines" class="card log" dir="ltr" lang="en" tabindex="0" :aria-label="t('diagnostics.logs')"><li v-for="(l, i) in shown" :key="i" :data-level="l.level"><span class="mono soft">{{ when(l.at) }} {{ l.level }}</span> {{ l.text }} <span v-if="Object.keys(l.more).length" class="soft">{{ more(l) }}</span></li></ol></section>
  </template>
  <FormDialog ref="dialog" action="cameras.restart" :title="asked ? `${t('cameras.restart')}: ${t(`part.${asked}`)}` : ''" :save="restart"><p v-if="asked">{{ t(`diagnostics.ask.${asked}`) }}</p></FormDialog>
</template>
