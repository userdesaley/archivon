<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import PhraseText from '../parts/PhraseText.vue';
import StateMark from '../parts/StateMark.vue';
import { ago, bytes, number, session, t } from '../lib/store.js';

const LOOK_OF_PART = { running: 'healthy', starting: 'unknown', restarting: 'unstable', stopping: 'offline', stopped: 'offline' };
const LOOK_OF_CAMERA = { healthy: 'healthy', degraded: 'degraded', unstable: 'unstable', offline: 'offline', paused: 'offline' };

const status = shallowRef(null);
const lost = ref(false);
let source;
let silence;
const alive = () => { clearTimeout(silence); silence = setTimeout(() => { lost.value = true; }, 30_000); };
onMounted(() => {
  source = new EventSource('api/status/live');
  source.onmessage = (e) => { status.value = JSON.parse(e.data); lost.value = false; alive(); };
  source.onerror = () => { lost.value = true; };                 // the browser tries again by itself
  source.addEventListener('signed-out', () => { source.close(); session.user = null; });
  alive();
});
onBeforeUnmount(() => { source?.close(); clearTimeout(silence); });

const cameras = computed(() => status.value?.recording.cameras ?? []);
const storage = computed(() => status.value?.storage ?? null);
const problems = computed(() => (lost.value ? [] : [...(status.value?.recording.problems ?? []), ...(storage.value?.problems ?? [])]));
const waiting = computed(() => (!lost.value && storage.value?.waiting?.files ? storage.value.waiting : null));
const lookOfFolder = (f) => (lost.value || f.state === 'unknown' ? 'unknown' : f.state !== 'ok' ? 'offline' : f.warnings.length ? 'degraded' : 'healthy');
const stateOfFolder = (f) => ({ unknown: 'unknown', degraded: 'warning' }[lookOfFolder(f)] ?? f.state);
const figure = (v, digits) => (lost.value || v === null ? '—' : number(v, digits));
</script>

<template>
  <h1>{{ t('page.status') }}</h1>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <p v-for="p in problems" :key="p" class="notice" role="status">{{ t(`problem.${p}`) }}</p>

  <section v-if="status" aria-labelledby="cameras-title">
    <h2 id="cameras-title">{{ t('cameras.title') }}</h2>
    <p v-if="!cameras.length" class="soft">{{ t('cameras.none') }}</p>
    <table v-else class="card">
      <thead><tr><th v-for="c in ['name', 'state', 'fps', 'mbps', 'lastData', 'restarts']" :key="c" scope="col">{{ t(`camera.${c}`) }}</th></tr></thead>
      <tbody>
        <tr v-for="c in cameras" :key="c.id">
          <th scope="row"><bdi>{{ c.name }}</bdi></th>
          <td class="main"><StateMark :look="lost ? 'unknown' : LOOK_OF_CAMERA[c.state] ?? 'unknown'" :text="t(`look.${lost ? 'unknown' : c.state}`)" /><p v-if="!lost && c.cause" class="soft">{{ t(`cause.${c.cause}`) }}</p></td>
          <td :data-label="t('camera.fps')"><bdi dir="ltr" class="mono">{{ figure(c.fps, 0) }}</bdi></td>
          <td :data-label="t('camera.mbps')"><bdi dir="ltr" class="mono">{{ figure(c.mbps, 1) }}{{ lost || c.mbps === null ? '' : ' Mbps' }}</bdi></td>
          <td :data-label="t('camera.lastData')">{{ lost || c.lastDataMs === null ? '—' : ago(c.lastDataMs) }}</td>
          <td :data-label="t('camera.restarts')"><bdi dir="ltr" class="mono">{{ figure(c.restarts, 0) }}</bdi></td>
        </tr>
      </tbody>
    </table>
  </section>

  <section v-if="storage" aria-labelledby="storage-title">
    <h2 id="storage-title">{{ t('storage.title') }}</h2>
    <p v-if="!storage.locations.length" class="soft">{{ t('storage.none') }}</p>
    <table v-else class="card">
      <thead><tr><th v-for="c in ['name', 'state', 'space', 'perDay', 'daysLeft', 'missing']" :key="c" scope="col">{{ t(`folder.${c}`) }}</th></tr></thead>
      <tbody>
        <tr v-for="f in storage.locations" :key="f.id">
          <th scope="row"><bdi>{{ f.name }}</bdi></th>
          <td class="main">
            <StateMark :look="lookOfFolder(f)" :text="t(`folder.${stateOfFolder(f)}`)" />
            <p v-for="w in lost ? [] : f.warnings" :key="w" class="soft">{{ t(`warning.${w}`) }}</p>
            <p v-if="!lost && f.cleanup" class="soft"><PhraseText name="folder.cleanup" :values="{ days: number(f.cleanup.days), needed: bytes(f.cleanup.needed), available: bytes(f.cleanup.available) }" /></p>
          </td>
          <td :data-label="t('folder.space')">
            <template v-if="!lost && f.total !== null">
              <PhraseText name="folder.free" :values="{ free: bytes(f.free), total: bytes(f.total) }" />
              <div class="bar" aria-hidden="true"><span :style="{ width: `${(1 - f.free / f.total) * 100}%` }"></span></div>
            </template>
            <template v-else>—</template>
          </td>
          <td :data-label="t('folder.perDay')"><template v-if="lost || f.state !== 'ok'">—</template><template v-else-if="f.perDay === null">{{ t('folder.tooEarly') }}</template><bdi v-else dir="ltr" class="mono">{{ bytes(f.perDay) }}</bdi></td>
          <td :data-label="t('folder.daysLeft')"><bdi dir="ltr" class="mono">{{ f.state === 'ok' ? figure(f.daysLeft, 0) : '—' }}</bdi></td>
          <td :data-label="t('folder.missing')"><bdi dir="ltr" class="mono">{{ f.state === 'unknown' ? '—' : figure(f.missing, 0) }}</bdi></td>
        </tr>
      </tbody>
    </table>
    <p v-if="waiting" :class="waiting.oldestMs > 3_600_000 ? 'notice' : 'soft'"><PhraseText :name="waiting.oldestMs > 3_600_000 ? 'storage.waitingLong' : 'storage.waiting'" :values="{ files: number(waiting.files), size: bytes(waiting.bytes), since: ago(waiting.oldestMs) }" /></p>
    <p v-if="!lost && storage.quarantine" class="soft"><PhraseText name="storage.quarantine" :values="{ files: number(storage.quarantine) }" /></p>
  </section>

  <section v-if="status" aria-labelledby="parts-title">
    <h2 id="parts-title">{{ t('parts.title') }}</h2>
    <ul class="parts">
      <li v-for="p in status.parts" :key="p.name" class="card">
        <h3>{{ t(`part.${p.name}`) }}</h3>
        <p class="soft">{{ t(`part.${p.name}.about`) }}</p>
        <StateMark :look="lost ? 'unknown' : LOOK_OF_PART[p.state] ?? 'unknown'" :text="t(`state.${lost ? 'unknown' : p.state}`)" />
        <dl>
          <div v-if="p.pid !== null"><dt>{{ t('field.process') }}</dt><dd><bdi dir="ltr" class="mono">{{ lost ? '—' : p.pid }}</bdi></dd></div>
          <div><dt>{{ t('field.restarts') }}</dt><dd><bdi dir="ltr" class="mono">{{ figure(p.restarts, 0) }}</bdi></dd></div>
          <div v-if="!lost && p.nextTryInMs !== null"><dt>{{ t('field.nextTry') }}</dt><dd><bdi dir="ltr" class="mono">{{ Math.ceil(p.nextTryInMs / 1000) }}</bdi> {{ t('unit.seconds') }}</dd></div>
        </dl>
      </li>
    </ul>
    <p class="soft">{{ t('page.version') }} <bdi dir="ltr">{{ status.version }}</bdi></p>
  </section>
</template>
