<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { CircleHelp, Maximize, MonitorPlay, Pause, Play, SkipBack, SkipForward, Trash2, Volume2, VolumeX } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { Player } from '../lib/player.js';
import { jump, nearest } from '../lib/spans.js';
import { clock, dateText, israel, momentsOf, rangeOf } from '../lib/time.js';
import { bytes, ended, go, language, may, note, number, place, say, t, when } from '../lib/store.js';
import CameraPicker from '../parts/CameraPicker.vue';
import FormDialog from '../parts/FormDialog.vue';
import PhraseText from '../parts/PhraseText.vue';
import TimeLine from '../parts/TimeLine.vue';

const RATES = [0.5, 1, 2, 4, 8, 16];
const SHORTCUTS = [['/', 'search'], ['Space', 'play'], ['← →', 'five'], ['Shift ← →', 'thirty'], ['Home End', 'ends'], ['?', 'help']];

const cameras = ref([]);
const hourAgo = israel(Date.now() - 3_600_000);
const form = ref({ camera: '', date: hourAgo.date, from: hourAgo.time.slice(0, 5), to: israel(Date.now()).time.slice(0, 5), fromSecond: false, toSecond: false });
const range = computed(() => rangeOf(form.value));
const result = shallowRef(null);                                  // the answer to the last search
const problem = ref(null);
const busy = ref(false);
const at = ref(null);
const current = ref(null);
const state = ref({ playing: false, waiting: false, ended: false });
const skipped = ref([]);
const lost = ref(false);
const rate = ref(1);
const muted = ref(true);
const now = ref(Date.now());
const picker = ref(null);
const video = ref(null);
const stage = ref(null);
const help = ref(null);
let player = null;
let timer = null;
let lastNote = 0;

/** A good file that this browser can't play must not look like a damaged one. */
const sorted = (list) => list.map((s) => (s.kind === 'ok' && !Player.plays(s.codec) ? { ...s, kind: 'foreign' } : s));
const segments = computed(() => sorted(result.value?.segments ?? []).map((s) => (skipped.value.includes(s.id) ? { ...s, kind: 'damaged' } : s)));
const foreign = computed(() => segments.value.some((s) => s.kind === 'foreign'));
const playable = computed(() => segments.value.filter((s) => s.kind === 'ok'));
const file = computed(() => playable.value.find((s) => s.id === current.value) ?? null);
const gaps = computed(() => playable.value.reduce((n, s, i, a) => n + (i && s.start - a[i - 1].end > 1500 ? 1 : 0), 0));

const queryOf = (r) => `camera=${r.camera.id}&from=${r.from}&to=${r.to}&asOf=${r.asOf}${Player.plays('hevc') ? '' : '&without=hevc'}`;
const ask = (camera, from, to) => get(`api/recordings?camera=${encodeURIComponent(camera)}&from=${from}&to=${to}`);
function failed(e) { if (!ended(e)) problem.value = t(`error.${e.code}`); }

async function search(camera, from, to, moment = from, play = true) {
  busy.value = true;
  problem.value = null;
  skipped.value = [];
  try {
    const r = await ask(camera, from, to);
    result.value = r;
    const list = sorted(r.segments);
    const first = nearest(list, moment);
    at.value = first?.at ?? null;
    note({ camera, from: new Date(from).toISOString(), to: new Date(to).toISOString(), ...(moment === from ? {} : { at: new Date(moment).toISOString() }) });
    await nextTick();
    if (first) player.load(list, queryOf(r), first.at, play); else player.empty();
  } catch (e) {
    failed(e);
  }
  busy.value = false;
}
function submit() {
  if (!form.value.camera) { picker.value.focus(); return; }
  if (range.value) search(form.value.camera, range.value.from, range.value.to);
}

/** While the range includes the present, new files are added without disturbing the player. */
async function refresh() {
  now.value = Date.now();
  const r = result.value;
  if (!r || r.to < r.asOf || document.hidden) return;
  try {
    const next = await ask(r.camera.id, r.from, r.to);
    if (result.value !== r) return;
    result.value = next;
    if (state.value.ended) goOn(r);
    else if (!playable.value.length) return;
  } catch (e) { ended(e); }
}
/** The player reached the end of what it knew. If something newer was recorded meanwhile, it continues there. */
function goOn(before) {
  const last = sorted(before.segments).filter((s) => s.kind === 'ok').at(-1);
  const newer = playable.value.find((s) => !last || s.start >= last.end - 500);
  if (newer) player.load(sorted(result.value.segments), queryOf(result.value), newer.start);
}

function seek(ms) {
  const n = nearest(segments.value, ms);
  if (!n) return;
  at.value = n.at;
  player.seek(n.at);
  remember(n.at, true);
}
const skip = (seconds) => { if (at.value !== null) seek(jump(segments.value, at.value, seconds)); };
function neighbour(step) {
  const i = playable.value.findIndex((s) => s.id === current.value);
  const s = playable.value[Math.min(playable.value.length - 1, Math.max(0, i + step))];
  if (s) seek(s.start);
}
function setRate(r) { rate.value = r; player.rate(r); }
function setMuted(m) { muted.value = m; video.value.muted = m; }
function full() { if (document.fullscreenElement) document.exitFullscreen(); else stage.value.requestFullscreen?.(); }

// --- deleting this range
const deleting = ref(null);
const doomed = ref(null);                                         // what the server says would be deleted
const word = ref('');
async function askDelete() {
  const { camera, from, to } = result.value;
  try {
    doomed.value = { range: { camera: camera.id, from, to }, ...await post('api/recordings/delete-preview', { camera: camera.id, from, to }) };
    word.value = '';
    player.pause();
    deleting.value.open();
  } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); }
}
async function remove() {
  const { range: r, files, from, to } = doomed.value;
  if (word.value.trim().toLowerCase() !== t('delete.word').toLowerCase()) throw Object.assign(new Error(), { code: 'delete-word' });
  await post('api/recordings/delete', { ...r, files, first: from, last: to });
  say('delete.done', false, { files: number(files) });
  search(r.camera, r.from, r.to, at.value ?? r.from, false);
}

/** Keeps the moment in the address, so it can be bookmarked or sent to somebody. */
function remember(ms, soon = false) {
  if (!result.value || (!soon && Date.now() - lastNote < 5_000)) return;
  lastNote = Date.now();
  const { camera, from, to } = result.value;
  note({ camera: camera.id, from: new Date(from).toISOString(), to: new Date(to).toISOString(), at: new Date(Math.floor(ms / 1000) * 1000).toISOString() });
}

function key(e) {
  const tag = e.target.tagName;
  if (e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return;
  if (tag === 'INPUT' && !['checkbox', 'radio'].includes(e.target.type)) { if (e.key === 'Escape') e.target.blur(); return; }
  if (tag === 'SELECT' || (e.key === ' ' && tag === 'BUTTON')) return;
  const actions = {
    '/': () => picker.value.focus(),
    ' ': () => player.toggle(),
    ArrowRight: () => skip(e.shiftKey ? 30 : 5),
    ArrowLeft: () => skip(e.shiftKey ? -30 : -5),
    Home: () => { if (playable.value.length) seek(playable.value[0].start); },
    End: () => { if (playable.value.length) seek(playable.value.at(-1).end - 1000); },
    '?': () => help.value.showModal(),
  };
  if (!actions[e.key]) return;
  e.preventDefault();
  actions[e.key]();
}

/** Names change while this page is open. */
async function renew() { try { cameras.value = (await get('api/cameras')).cameras; } catch { /* the list from before is still good */ } }

onMounted(async () => {
  player = new Player(video.value, {
    time: (ms, id) => { at.value = ms; current.value = id; if (state.value.playing) remember(ms); },
    state: (s) => { const was = state.value.ended; state.value = s; if (s.ended && !was) refresh(); },
    bad: (id) => { skipped.value = [...skipped.value, id]; },
    lost: () => { lost.value = true; },
    back: () => { lost.value = false; },
    refused: (status) => { if (!ended({ status })) problem.value = t(status === 503 ? 'error.database' : 'error.failed'); },
  });
  document.addEventListener('keydown', key);
  timer = setInterval(refresh, 20_000);
  try {
    cameras.value = (await get('api/cameras')).cameras;
  } catch (e) { failed(e); return; }
  const { camera, from, to, at: moment } = place.query;
  const [a, b, m] = [from, to, moment ?? from].map((x) => Date.parse(x ?? ''));
  if (camera && a < b) {
    const [f, l] = [israel(a), israel(b)];
    form.value = { camera, date: f.date, from: f.time.slice(0, 5), to: l.time.slice(0, 5), fromSecond: momentsOf(f.date, f.time)[1] === a, toSecond: momentsOf(l.date, l.time)[1] === b };
    search(camera, a, b, Number.isNaN(m) ? a : m, false);
  } else if (cameras.value.length === 1) form.value.camera = cameras.value[0].id;
});
onBeforeUnmount(() => { player?.close(); clearInterval(timer); document.removeEventListener('keydown', key); });
</script>

<template>
  <h1 class="unseen">{{ t('page.playback') }}</h1>
  <form class="search card" role="search" @submit.prevent="submit">
    <CameraPicker ref="picker" v-model="form.camera" :cameras="cameras" @open="renew" />
    <label>{{ t('search.date') }}<input v-model="form.date" type="date" required></label>
    <label>{{ t('search.from') }}<input v-model="form.from" type="time" required></label>
    <label>{{ t('search.to') }}<input v-model="form.to" type="time" required></label>
    <button type="submit" class="primary" :disabled="busy || !range">{{ t('search.submit') }}</button>
    <button v-if="may('live.view')" type="button" class="to-live" :disabled="!form.camera" @click="go('live', { camera: form.camera })"><MonitorPlay :size="18" aria-hidden="true" />{{ t('live.button') }}</button>
    <p v-if="range?.fromTwice || range?.toTwice" class="twice">
      {{ t('search.twice') }}
      <label v-if="range.fromTwice" class="check"><input v-model="form.fromSecond" type="checkbox">{{ t('search.fromSecond') }}</label>
      <label v-if="range.toTwice" class="check"><input v-model="form.toSecond" type="checkbox">{{ t('search.toSecond') }}</label>
    </p>
  </form>

  <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
  <p v-if="!cameras.length && !problem" class="soft">{{ t('search.noCameras') }}</p>
  <p v-if="!Player.supported()" class="notice bad" role="alert">{{ t('player.unsupported') }}</p>

  <div v-show="result" class="watch">
    <div class="screen">
      <div ref="stage" class="stage">
        <video ref="video" playsinline muted preload="auto" @click="player.toggle()"></video>
        <p v-if="result" class="caption"><strong><bdi>{{ result.camera.name }}</bdi></strong><bdi v-if="at !== null" dir="ltr" class="mono">{{ dateText(at, language) }} {{ clock(at) }}</bdi></p>
        <p v-if="result && !playable.length" class="over">{{ t(foreign ? 'player.foreign' : 'player.nothing') }}</p>
        <p v-else-if="lost" class="over" role="alert">{{ t('player.lost') }}</p>
        <p v-else-if="state.waiting" class="over">{{ t('player.waiting') }}</p>
      </div>
      <!-- The controls follow the direction of time, so they are not mirrored in Hebrew. -->
      <div class="controls" dir="ltr">
        <button type="button" :aria-label="t('player.back30')" @click="skip(-30)">−30</button>
        <button type="button" :aria-label="t('player.back5')" @click="skip(-5)">−5</button>
        <button type="button" class="primary big" :aria-label="t(state.playing ? 'player.pause' : 'player.play')" @click="player.toggle()"><component :is="state.playing ? Pause : Play" :size="22" aria-hidden="true" /></button>
        <button type="button" :aria-label="t('player.forward5')" @click="skip(5)">+5</button>
        <button type="button" :aria-label="t('player.forward30')" @click="skip(30)">+30</button>
        <div class="rates" role="group" :aria-label="t('player.rate')">
          <button v-for="r in RATES" :key="r" type="button" :aria-pressed="r === rate" @click="setRate(r)">{{ r }}×</button>
        </div>
        <button v-if="file?.audio" type="button" class="icon" :aria-label="t(muted ? 'player.unmute' : 'player.mute')" @click="setMuted(!muted)"><component :is="muted ? VolumeX : Volume2" :size="20" aria-hidden="true" /></button>
        <button type="button" class="icon" :aria-label="t('player.full')" @click="full"><Maximize :size="20" aria-hidden="true" /></button>
        <button type="button" class="icon" :aria-label="t('help.title')" @click="help.showModal()"><CircleHelp :size="20" aria-hidden="true" /></button>
      </div>
      <TimeLine v-if="result" :segments="segments" :from="result.from" :to="result.to" :at="at" :writing-since="result.writingSince" :now="now" @seek="seek" />
    </div>

    <aside v-if="result">
      <section class="card">
        <h2>{{ t('file.title') }}</h2>
        <dl v-if="file">
          <div><dt>{{ t('file.start') }}</dt><dd><bdi dir="ltr" class="mono">{{ clock(file.start) }}</bdi></dd></div>
          <div><dt>{{ t('file.end') }}</dt><dd><bdi dir="ltr" class="mono">{{ clock(file.end) }}</bdi></dd></div>
          <div><dt>{{ t('file.length') }}</dt><dd><bdi dir="ltr" class="mono">{{ number((file.end - file.start) / 1000, 1) }}</bdi> {{ t('unit.seconds') }}</dd></div>
          <div><dt>{{ t('file.size') }}</dt><dd><bdi dir="ltr" class="mono">{{ bytes(file.size) }}</bdi></dd></div>
          <div v-if="file.width"><dt>{{ t('file.picture') }}</dt><dd><bdi dir="ltr" class="mono">{{ file.width }}×{{ file.height }} {{ file.codec }}</bdi></dd></div>
        </dl>
        <p v-else class="soft">—</p>
        <div class="row" dir="ltr">
          <button type="button" @click="neighbour(-1)"><SkipBack :size="18" aria-hidden="true" /><span>{{ t('file.previous') }}</span></button>
          <button type="button" @click="neighbour(1)"><span>{{ t('file.next') }}</span><SkipForward :size="18" aria-hidden="true" /></button>
        </div>
      </section>
      <section class="card">
        <h2>{{ t('range.title') }}</h2>
        <dl>
          <div><dt>{{ t('range.files') }}</dt><dd><bdi class="mono">{{ number(playable.length) }}</bdi></dd></div>
          <div><dt>{{ t('range.gaps') }}</dt><dd><bdi class="mono">{{ number(gaps) }}</bdi></dd></div>
          <div v-if="segments.some((s) => s.kind === 'damaged')"><dt>{{ t('kind.damaged') }}</dt><dd><bdi class="mono">{{ number(segments.filter((s) => s.kind === 'damaged').length) }}</bdi></dd></div>
          <div v-if="segments.some((s) => s.kind === 'deleted')"><dt>{{ t('kind.deleted') }}</dt><dd><bdi class="mono">{{ number(segments.filter((s) => s.kind === 'deleted').length) }}</bdi></dd></div>
        </dl>
        <p v-if="foreign" class="soft">{{ t('range.foreign') }}</p>
        <button v-if="may('recordings.delete') && segments.some((s) => s.kind !== 'deleted')" type="button" @click="askDelete"><Trash2 :size="18" aria-hidden="true" />{{ t('delete.button') }}</button>
      </section>
    </aside>
  </div>

  <FormDialog ref="deleting" danger action="delete.submit" :title="t('delete.title')" :save="remove" :blocked="!doomed?.files">
    <template v-if="doomed">
      <p v-if="doomed.files" class="notice bad"><strong><bdi>{{ doomed.camera }}</bdi></strong><span class="line"><PhraseText name="delete.what" :values="{ from: when(doomed.from), to: when(doomed.to), files: number(doomed.files), size: bytes(doomed.bytes) }" /></span></p>
      <p v-else class="notice">{{ t('delete.nothing') }}</p>
      <p v-if="doomed.moving" class="soft">{{ t('delete.moving', { files: number(doomed.moving) }) }}</p>
      <p v-if="doomed.stay" class="soft">{{ t('delete.stay', { files: number(doomed.stay) }) }}</p>
      <template v-if="doomed.files">
        <p>{{ t('delete.forever') }}</p>
        <label><PhraseText name="delete.type" :values="{ word: t('delete.word') }" /><input v-model="word" required dir="auto" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      </template>
    </template>
  </FormDialog>

  <dialog ref="help" aria-labelledby="help-title">
    <h2 id="help-title">{{ t('help.title') }}</h2>
    <dl><div v-for="[keys, name] in SHORTCUTS" :key="keys"><dt>{{ t(`help.${name}`) }}</dt><dd><kbd dir="ltr">{{ keys }}</kbd></dd></div></dl>
    <form method="dialog" @submit.prevent="help.close()"><button type="submit" class="primary">{{ t('action.close') }}</button></form>
  </dialog>
</template>
