<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { CirclePlay } from '@lucide/vue';
import { shownAddress } from '../../../server/src/shared/camera-address.js';
import { get } from '../lib/api.js';
import { LOOK_OF_CAMERA } from '../lib/looks.js';
import { polled } from '../lib/polled.js';
import { ago, bytes, ended, go, linkTo, may, number, place, t, when } from '../lib/store.js';
import AlertRow from '../parts/AlertRow.vue';
import PhraseText from '../parts/PhraseText.vue';
import StateMark from '../parts/StateMark.vue';

const { data, lost, load } = polled(() => `api/sources/details?id=${encodeURIComponent(place.query.id ?? '')}`);
const alerts = ref(null);
async function findAlerts() { if (may('alerts.view')) try { alerts.value = (await get(`api/alerts/earlier?camera=${encodeURIComponent(place.query.id ?? '')}`)).alerts; } catch (e) { ended(e); } }
onMounted(() => { load(); findAlerts(); });
watch(() => place.query.id, (id) => { if (place.page === 'camera' && id) { data.value = null; alerts.value = null; load(); findAlerts(); } });

const status = computed(() => (lost.value ? null : data.value?.status));
const minutes = computed(() => data.value?.past?.minutes ?? []);
const highest = computed(() => Math.max(0.1, ...minutes.value.map((m) => m.mbps ?? 0)));
const average = computed(() => { const l = minutes.value.filter((m) => m.mbps !== null); return l.length ? l.reduce((a, m) => a + m.mbps, 0) / l.length : null; });
const silent = computed(() => minutes.value.filter((m) => m.mbps === null).length);
const unit = (v, digits, u) => (v === null || v === undefined ? '—' : `${number(v, digits)} ${u}`);
const clock = (at) => when(at).slice(-8, -3);
</script>

<template>
  <div class="row between"><h1><bdi>{{ data?.camera.name ?? t('camera.name') }}</bdi></h1>
    <a v-if="data?.last && may('playback.view')" class="button" :href="linkTo('playback', { camera: data.camera.id })" @click.exact.prevent="go('playback', { camera: data.camera.id })"><CirclePlay :size="18" aria-hidden="true" />{{ t('details.watch') }}</a></div>
  <p v-if="lost" class="notice bad" role="alert">{{ data ? t('connection.lost') : t('details.notFound') }}</p>
  <template v-if="data">
    <div class="parts">
      <section class="card" aria-labelledby="d-source"><h2 id="d-source">{{ t('details.source') }}</h2>
        <StateMark :look="LOOK_OF_CAMERA[status?.state] ?? 'unknown'" :text="t(`look.${status?.state ?? 'unknown'}`)" />
        <p v-if="status?.cause" class="soft">{{ t(`cause.${status.cause}`) }}</p>
        <dl>
          <div><dt>{{ t('field.protocol') }}</dt><dd>{{ t(`protocol.${data.camera.protocol}`) }}</dd></div>
          <div v-if="data.camera.address || data.camera.url"><dt>{{ t('field.address') }}</dt><dd class="break"><bdi dir="ltr" class="mono">{{ shownAddress(data.camera) }}</bdi></dd></div>
          <div v-if="data.camera.networkCard"><dt>{{ t('field.networkCard') }}</dt><dd><bdi dir="ltr" class="mono">{{ data.camera.networkCard }}</bdi></dd></div>
          <div><dt>{{ t('camera.lastData') }}</dt><dd>{{ status && status.lastDataMs !== null ? ago(status.lastDataMs) : '—' }}</dd></div>
          <div><dt>{{ t('camera.restarts') }}</dt><dd><bdi dir="ltr" class="mono">{{ status ? number(status.restarts) : '—' }}</bdi></dd></div>
          <div v-if="status && status.nextTryMs !== null"><dt>{{ t('field.nextTry') }}</dt><dd>{{ number(Math.ceil(status.nextTryMs / 1000)) }} {{ t('unit.seconds') }}</dd></div>
        </dl></section>
      <section class="card" aria-labelledby="d-stream"><h2 id="d-stream">{{ t('details.stream') }}</h2>
        <dl>
          <div><dt>{{ t('file.picture') }}</dt><dd><bdi dir="ltr" class="mono">{{ data.last?.width ? `${data.last.width}×${data.last.height} ${data.last.codec?.toUpperCase()}` : '—' }}</bdi></dd></div>
          <div><dt>{{ t('camera.fps') }}</dt><dd><bdi dir="ltr" class="mono">{{ unit(status?.fps, 0, 'fps') }}</bdi></dd></div>
          <div><dt>{{ t('camera.mbps') }}</dt><dd><bdi dir="ltr" class="mono">{{ unit(status?.mbps, 1, 'Mbps') }}</bdi></dd></div>
          <div><dt>{{ t('details.audio') }}</dt><dd>{{ data.last ? t(data.last.audio ? 'value.yes' : 'value.no') : '—' }}</dd></div>
        </dl></section>
      <section class="card" aria-labelledby="d-recording"><h2 id="d-recording">{{ t('details.recording') }}</h2>
        <dl>
          <div><dt>{{ t('details.now') }}</dt><dd>{{ status ? t(status.writingSinceMs ? 'value.yes' : 'value.no') : '—' }}</dd></div>
          <div><dt>{{ t('overview.hour') }}</dt><dd><template v-if="data.hour?.expected">{{ t('details.minutes', { minutes: number(data.hour.minutes), expected: number(data.hour.expected) }) }}</template><template v-else>—</template></dd></div>
          <div><dt>{{ t('details.lastFile') }}</dt><dd>{{ data.last ? when(data.last.end) : '—' }}</dd></div>
          <div><dt>{{ t('details.dayBytes') }}</dt><dd><bdi dir="ltr" class="mono">{{ bytes(data.day.playable.bytes) }}</bdi></dd></div>
        </dl></section>
      <section class="card" aria-labelledby="d-playback"><h2 id="d-playback">{{ t('details.playback') }}</h2>
        <dl>
          <div><dt>{{ t('details.playable') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.day.playable.files) }}</bdi></dd></div>
          <div><dt>{{ t('details.damaged') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.day.damaged) }}</bdi></dd></div>
          <div><dt>{{ t('folder.missing') }}</dt><dd><bdi dir="ltr" class="mono">{{ number(data.day.deleted) }}</bdi></dd></div>
        </dl>
        <p v-if="data.last?.codec && data.last.codec !== 'h264'" class="soft">{{ t('try.codec') }}</p></section>
    </div>

    <p v-if="data.camera.protocol === 'hls'" class="soft">{{ t('hls.note') }}</p>
    <section class="card pad" aria-labelledby="d-rate"><h2 id="d-rate">{{ t('details.rate') }}</h2>
      <p v-if="!minutes.length" class="soft">{{ t('details.rateNone') }}</p>
      <template v-else>
        <p class="soft"><PhraseText name="details.rateText" :values="{ average: unit(average ?? 0, 1, 'Mbps'), highest: unit(average === null ? 0 : highest, 1, 'Mbps'), silent: number(silent) }" /></p>
        <svg class="rate" viewBox="0 0 600 90" preserveAspectRatio="none" aria-hidden="true"><g v-for="(m, i) in minutes" :key="m.at"><title>{{ `${clock(m.at)} ${unit(m.mbps, 1, 'Mbps')}` }}</title><rect :x="((61 - minutes.length + i) * 600) / 61 + 1" width="7.8" :y="m.mbps === null ? 0 : 90 - (m.mbps / highest) * 86" :height="m.mbps === null ? 90 : Math.max(1, (m.mbps / highest) * 86)" :class="m.mbps === null ? 'none' : 'some'" /></g></svg>
        <p class="row between soft" dir="ltr"><bdi class="mono">{{ clock(minutes.at(-1).at - 3_600_000) }}</bdi><bdi class="mono">{{ clock(minutes.at(-1).at) }}</bdi></p>
      </template></section>

    <section v-if="may('alerts.view')" aria-labelledby="d-alerts"><h2 id="d-alerts">{{ t('details.alerts') }}</h2>
      <p v-if="alerts && !alerts.length" class="soft">{{ t('details.alertsNone') }}</p>
      <ul v-else-if="alerts" class="card alerts"><AlertRow v-for="a in alerts.slice(0, 5)" :key="a.id" :alert="a" /></ul></section>

    <section class="card pad" aria-labelledby="d-events"><h2 id="d-events">{{ t('details.events') }}</h2>
      <p v-if="!data.past" class="soft">{{ t('error.no-answer') }}</p>
      <p v-else-if="!data.past.events.length" class="soft">{{ t('details.eventsNone') }}</p>
      <ul v-else class="events"><li v-for="(e, i) in data.past.events" :key="i"><bdi dir="ltr" class="mono">{{ when(e.at) }}</bdi><span>{{ t(`event.${e.what}`) }}<template v-if="e.cause"> · {{ t(`cause.${e.cause}`) }}</template></span></li></ul>
      <p class="soft">{{ t('details.eventsNote') }}</p></section>
  </template>
</template>
