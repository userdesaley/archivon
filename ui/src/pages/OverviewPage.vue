<script setup>
import { computed, onMounted } from 'vue';
import { liveStatus } from '../lib/live.js';
import { LOOK_OF_CAMERA } from '../lib/looks.js';
import { polled } from '../lib/polled.js';
import { ago, go, linkTo, may, number, t } from '../lib/store.js';
import StateMark from '../parts/StateMark.vue';

const { status, lost } = liveStatus();
const { data: hours, load } = polled('api/overview', 20_000);
onMounted(load);

const cameras = computed(() => status.value?.recording.cameras ?? []);
const STATES = ['healthy', 'degraded', 'unstable', 'offline', 'paused', 'unknown', 'off'];
const counts = computed(() => STATES.map((s) => [s, cameras.value.filter((c) => (lost.value ? 'unknown' : c.state) === s).length]).filter(([, n]) => n));
const hourOf = computed(() => new Map((hours.value?.hour.cameras ?? []).map((c) => [c.id, c])));
const known = computed(() => [...hourOf.value.values()].filter((c) => c.expected));
const hour = computed(() => {
  const expected = known.value.reduce((a, c) => a + c.expected, 0);
  return expected ? { share: Math.min(1, known.value.reduce((a, c) => a + Math.min(c.minutes, c.expected), 0) / expected), files: known.value.reduce((a, c) => a + c.files, 0) } : null;
});
const folders = computed(() => status.value?.storage?.locations ?? []);
const fullest = computed(() => folders.value.filter((f) => f.daysLeft !== null).sort((a, b) => a.daysLeft - b.daysLeft)[0] ?? null);
/** Under 100 % must never be shown as 100 %. */
const percent = (share) => `${number(Math.floor(share * 1000) / 10, 1)}%`;

/** What somebody should look at, most urgent first: {key, look, text, page, query} */
const attention = computed(() => {
  if (!status.value || lost.value) return [];
  const s = status.value;
  const list = [];
  for (const p of new Set([...s.recording.problems, ...(s.storage?.problems ?? [])])) list.push({ key: p, look: 'offline', text: t(`problem.${p}`), page: 'diagnostics' });
  for (const p of s.parts) if (!['running', 'starting'].includes(p.state)) list.push({ key: p.name, look: 'offline', text: `${t(`part.${p.name}`)}: ${t(`state.${p.state}`)}`, page: 'diagnostics' });
  for (const f of folders.value) {
    if (!['ok', 'unknown'].includes(f.state)) list.push({ key: f.id, look: 'offline', text: `${f.name}: ${t(`folder.${f.state}`)}`, page: 'storage' });
    if (f.deletion?.on && f.deletion.why) list.push({ key: `${f.id} deletion`, look: 'offline', text: `${f.name}: ${t('alert.deletion-stopped')}`, page: 'storage' });
    for (const w of f.warnings) list.push({ key: f.id + w, look: 'degraded', text: `${f.name}: ${t(`warning.${w}`)}`, page: 'storage' });
  }
  for (const c of cameras.value) {
    const h = hourOf.value.get(c.id);
    const missing = h?.expected ? h.expected - h.minutes : 0;
    const bad = !['healthy', 'off', 'unknown'].includes(c.state);
    if (!bad && missing < 1) continue;
    const facts = [bad ? t(`look.${c.state}`) : null, c.cause ? t(`cause.${c.cause}`) : null, missing >= 1 ? t('overview.missing', { minutes: number(missing) }) : null].filter(Boolean);
    list.push({ key: c.id, look: bad ? LOOK_OF_CAMERA[c.state] : 'degraded', text: `${c.name}: ${facts.join(' · ')}`, page: 'camera', query: { id: c.id } });
  }
  return list;
});
const MAX = 12;
const PERMISSION = { diagnostics: 'system.diagnostics', storage: 'storage.view', camera: 'health.view' };
const figure = (v, digits) => (lost.value || v === null ? '—' : number(v, digits));
</script>

<template>
  <h1>{{ t('page.overview') }}</h1>
  <p v-if="lost" class="notice bad" role="alert">{{ t('connection.lost') }}</p>
  <template v-if="status">
    <div class="parts">
      <section class="card" aria-labelledby="o-cameras"><h2 id="o-cameras">{{ t('cameras.title') }}</h2>
        <p v-if="!cameras.length" class="soft">{{ t('cameras.empty') }}</p>
        <StateMark v-for="[s, n] in counts" :key="s" :look="LOOK_OF_CAMERA[s] ?? 'unknown'" :text="`${number(n)} ${t(`look.${s}`)}`" /></section>
      <section class="card" aria-labelledby="o-hour"><h2 id="o-hour">{{ t('overview.hour') }}</h2>
        <p class="big"><bdi dir="ltr">{{ hour && !lost ? percent(hour.share) : '—' }}</bdi></p>
        <p class="soft">{{ hour ? t('overview.hourNote', { files: number(hour.files) }) : t('overview.hourNothing') }}</p></section>
      <section v-if="status.storage" class="card" aria-labelledby="o-full"><h2 id="o-full">{{ t('folder.daysLeft') }}</h2>
        <p class="big"><bdi dir="ltr">{{ fullest && !lost ? number(Math.floor(fullest.daysLeft)) : '—' }}</bdi></p>
        <p class="soft"><bdi v-if="fullest">{{ fullest.name }}</bdi><template v-else>{{ t('folder.tooEarly') }}</template></p></section>
    </div>

    <section v-if="!lost" aria-labelledby="o-attention"><h2 id="o-attention">{{ t('overview.attention') }}</h2>
      <p v-if="!attention.length" class="card pad"><StateMark look="healthy" :text="t('overview.fine')" /></p>
      <ul v-else class="card attention">
        <li v-for="a in attention.slice(0, MAX)" :key="a.key"><StateMark :look="a.look" :text="a.text" /><a v-if="may(PERMISSION[a.page])" :href="linkTo(a.page, a.query)" @click.exact.prevent="go(a.page, a.query)">{{ t('action.show') }}<span class="unseen">: {{ a.text }}</span></a></li>
        <li v-if="attention.length > MAX" class="soft">{{ t('overview.more', { count: number(attention.length - MAX) }) }}</li>
      </ul>
    </section>

    <section v-if="cameras.length" aria-labelledby="o-table"><h2 id="o-table">{{ t('overview.each') }}</h2>
      <table class="card">
        <thead><tr><th v-for="c in ['name', 'state', 'fps', 'mbps', 'lastData', 'hour']" :key="c" scope="col">{{ t(`camera.${c}`) }}</th></tr></thead>
        <tbody>
          <tr v-for="c in cameras" :key="c.id">
            <th scope="row"><a :href="linkTo('camera', { id: c.id })" @click.exact.prevent="go('camera', { id: c.id })"><bdi>{{ c.name }}</bdi></a></th>
            <td class="main"><StateMark :look="lost ? 'unknown' : LOOK_OF_CAMERA[c.state] ?? 'unknown'" :text="t(`look.${lost ? 'unknown' : c.state}`)" /></td>
            <td :data-label="t('camera.fps')"><bdi dir="ltr" class="mono">{{ figure(c.fps, 0) }}</bdi></td>
            <td :data-label="t('camera.mbps')"><bdi dir="ltr" class="mono">{{ figure(c.mbps, 1) }}{{ lost || c.mbps === null ? '' : ' Mbps' }}</bdi></td>
            <td :data-label="t('camera.lastData')">{{ lost || c.lastDataMs === null ? '—' : ago(c.lastDataMs) }}</td>
            <td :data-label="t('camera.hour')"><bdi dir="ltr" class="mono">{{ hourOf.get(c.id)?.expected ? percent(Math.min(1, hourOf.get(c.id).minutes / hourOf.get(c.id).expected)) : '—' }}</bdi></td>
          </tr>
        </tbody>
      </table>
    </section>
  </template>
</template>
