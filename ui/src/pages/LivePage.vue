<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowLeft, Check, Expand, History, Maximize, Pencil, Plus, Save, Shrink, Trash2, Volume2, VolumeX, X } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { liveRoom } from '../lib/live-view/room.js';
import { ended, go, language, may, number, place, say, t, when } from '../lib/store.js';
import CameraList from '../parts/CameraList.vue';
import FieldLine from '../parts/FieldLine.vue';
import FormDialog from '../parts/FormDialog.vue';
import LiveBox from '../parts/LiveBox.vue';

const KINDS = { 1: 1, 4: 4, 9: 9, 16: 16, '1+5': 6 };            // how many boxes each has. The first of "1+5" is the large one
const MOST = 16;
const LOOK_BACK_MS = 10 * 60_000;
const CLOSE_OTHERS_MS = 5_000;
const DAY_MS = 86_400_000;

// --- what is arranged
const kind = ref('4');
const boxes = ref(Array(MOST).fill(null));                        // ids of cameras. More than the boxes there are now, so that a wrong click loses nothing
const layouts = ref([]);
const layout = ref(null);                                         // the id of the saved one that was opened
const ready = ref(false);
const chosen = ref(0);
const editing = ref(false);
const sound = ref(false);
const problem = ref(null);
const single = computed(() => place.query.camera ?? null);        // one camera alone, without touching what is arranged

const narrow = matchMedia('(max-width: 760px)');
const phone = ref(narrow.matches);
const measure = () => { phone.value = narrow.matches; };
const size = computed(() => (phone.value ? Math.min(4, KINDS[kind.value]) : KINDS[kind.value]));
const here = computed(() => boxes.value.slice(0, size.value));
const kept = computed(() => boxes.value.slice(KINDS[kind.value]).filter((id) => room.known.value.has(id)));

// --- one large picture
const large = ref(null);
const alone = ref(false);                                         // the others are closed already
let closing = null;
watch(large, (id) => { clearTimeout(closing); alone.value = false; if (id) closing = setTimeout(() => { alone.value = true; }, CLOSE_OTHERS_MS); });
const only = computed(() => single.value ?? large.value);

const wanted = computed(() => {
  if (!ready.value) return [];
  if (single.value) return [single.value];
  if (large.value && alone.value) return [large.value];
  return [...new Set([large.value, here.value[chosen.value], ...here.value])].filter(Boolean);
});
const room = liveRoom(wanted);

/** The cameras that have a box, always in the same order, so that the page never moves a running <video>. */
const films = computed(() => [...new Set([...here.value, single.value])].filter((id) => room.known.value.has(id)).sort());
const boxOf = (id) => here.value.indexOf(id);
const empty = computed(() => (only.value ? [] : here.value.map((id, i) => (room.known.value.has(id) ? null : i)).filter((i) => i !== null)));
const current = computed(() => room.known.value.get(only.value ?? here.value[chosen.value]) ?? null);
const picture = computed(() => (current.value ? room.shown[current.value.id] ?? null : null));
const audible = computed(() => (sound.value && picture.value?.sound ? current.value.id : null));
const columns = computed(() => (only.value || phone.value ? 1 : { 1: 1, 4: 2, 9: 3, 16: 4, '1+5': 3 }[kind.value]));
const rows = computed(() => (only.value ? 1 : phone.value ? size.value : columns.value));
/** The place of a box, as [row, column, how large]. The same in both languages. */
function spot(i) {
  if (kind.value === '1+5' && !phone.value) return [[1, 1, 2], [1, 3, 1], [2, 3, 1], [3, 1, 1], [3, 2, 1], [3, 3, 1]][i];
  return [Math.floor(i / columns.value) + 1, (i % columns.value) + 1, 1];
}
function area(i) {
  if (only.value) return '1 / 1';
  const [r, c, n] = spot(i);
  return `${r} / ${c} / span ${n} / span ${n}`;
}

// --- changing it
let saving = null;
function keep() {
  clearTimeout(saving);
  saving = setTimeout(async () => { try { await post('api/live/layouts/last', { kind: kind.value, boxes: boxes.value, layout: layout.value }); } catch (e) { ended(e); } }, 700);
}
function setKind(k) { kind.value = k; large.value = null; chosen.value = Math.min(chosen.value, size.value - 1); keep(); }
function open(l) { kind.value = l.kind; boxes.value = Array.from({ length: MOST }, (_, i) => l.boxes[i] ?? null); large.value = null; chosen.value = 0; }
function pick(id) { layout.value = id; const l = layouts.value.find((x) => x.id === id); if (l) open(l); keep(); }
const saved = computed(() => layouts.value.find((l) => l.id === layout.value) ?? null);
const changed = computed(() => saved.value !== null && (saved.value.kind !== kind.value || boxes.value.slice(0, KINDS[kind.value]).some((id, i) => id !== (saved.value.boxes[i] ?? null))));

/** Puts a camera into a box. One that is in another box already changes places. */
function put(id, i) {
  const next = [...boxes.value];
  const from = next.indexOf(id);
  if (from >= 0) next[from] = next[i];
  next[i] = id;
  boxes.value = next;
  keep();
}
function choose(id) {
  put(id, chosen.value);
  const free = here.value.findIndex((x) => !room.known.value.has(x));
  if (free >= 0) chosen.value = free;
}
function clear(i) { boxes.value = boxes.value.map((id, x) => (x === i ? null : id)); keep(); }
function swap(a, b) { const next = [...boxes.value]; [next[a], next[b]] = [next[b], next[a]]; boxes.value = next; chosen.value = b; keep(); }

const list = ref(null);
const grid = ref(null);
function edit(on) { editing.value = on; if (on) { large.value = null; sound.value = false; } }
async function add(i) { chosen.value = i; edit(true); await nextTick(); list.value.focus(); }

// --- saving under a name
const naming = ref(null);
const removing = ref(null);
const name = ref('');
const issues = ref([]);
function askName() { name.value = ''; issues.value = []; naming.value.open(); }
async function save(id, as) {
  issues.value = [];
  try {
    const r = await post('api/live/layouts/save', { ...(id ? { id } : {}), name: as, kind: kind.value, boxes: boxes.value });
    layouts.value = (await get('api/live/layouts')).layouts;
    layout.value = r.id;
    boxes.value = boxes.value.map((x, i) => (i < KINDS[kind.value] ? x : null));
    keep();
    say('live.saved');
  } catch (e) { issues.value = e.issues ?? []; throw e; }
}
async function saveSame() { try { await save(layout.value, saved.value.name); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
async function remove() {
  await post('api/live/layouts/remove', { id: layout.value });
  layouts.value = layouts.value.filter((l) => l.id !== layout.value);
  layout.value = null;
  keep();
}

// --- dragging, with a mouse or a finger
const drag = ref(null);                                           // {id, x, y, over}
const boxAt = (x, y) => { const b = document.elementsFromPoint(x, y).map((e) => e.closest('[data-box]')).find(Boolean); return b ? Number(b.dataset.box) : null; };
function grab(e, id) {
  // A finger must be able to scroll the list, so it drags only at the handle.
  if (!editing.value || e.button !== 0 || (e.pointerType !== 'mouse' && !e.target.closest('.grip'))) return;
  const from = [e.clientX, e.clientY];
  const gone = new AbortController();
  const { signal } = gone;
  addEventListener('pointermove', (m) => { if (drag.value || Math.hypot(m.clientX - from[0], m.clientY - from[1]) > 6) drag.value = { id, x: m.clientX, y: m.clientY, over: boxAt(m.clientX, m.clientY) }; }, { signal });
  addEventListener('pointercancel', () => { gone.abort(); drag.value = null; }, { signal });
  addEventListener('pointerup', () => {
    gone.abort();
    if (!drag.value) return;
    if (drag.value.over !== null) { put(id, drag.value.over); chosen.value = drag.value.over; }
    drag.value = null;
    // The click that follows would choose the camera a second time.
    addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true, signal: AbortSignal.timeout(50) });
  }, { signal });
}

// --- keyboard: one stop for the whole grid, and arrows between the boxes
const STEPS = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
function neighbour(i, [down, right]) {
  const covers = (x, r, c) => { const [a, b, n] = spot(x); return r >= a && r < a + n && c >= b && c < b + n; };
  const [r, c, n] = spot(i);
  const to = [down > 0 ? r + n : r + down, right > 0 ? c + n : c + right];
  const found = here.value.findIndex((_, x) => covers(x, ...to));
  return found < 0 ? i : found;
}
async function key(e) {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (STEPS[e.key] && !only.value) {
    e.preventDefault();
    const to = neighbour(chosen.value, STEPS[e.key]);
    if (editing.value && e.shiftKey) swap(chosen.value, to); else chosen.value = to;
    await nextTick();
    grid.value.querySelector(`[data-box="${chosen.value}"]`)?.focus();
  } else if (e.key === 'Enter') { e.preventDefault(); if (editing.value) list.value.focus(); else if (current.value) enlarge(); } else if (['Delete', 'Backspace'].includes(e.key) && editing.value) { e.preventDefault(); clear(chosen.value); } else if (e.key === 'Escape' && large.value) large.value = null;
}

function enlarge() { if (single.value || editing.value) return; large.value = large.value ? null : current.value.id; }
function recordings() { const now = Date.now(); go('playback', { camera: current.value.id, from: new Date(now - LOOK_BACK_MS).toISOString(), to: new Date(now).toISOString() }); }

// --- full screen, where the display must not go dark
const stage = ref(null);
let awake = null;
function full() { if (document.fullscreenElement) document.exitFullscreen(); else stage.value.requestFullscreen?.(); }
async function stayAwake() {
  if (document.fullscreenElement && !document.hidden) { try { awake = await navigator.wakeLock?.request('screen'); } catch { /* the browser decides */ } } else { awake?.release().catch(() => {}); awake = null; }
}

const waiting = computed(() => Object.values(room.shown).some((s) => s.state === 'full'));
const clockNow = ref(Date.now());
const endsSoon = computed(() => room.until.value !== null && room.until.value - clockNow.value < DAY_MS);
let minute = null;

onMounted(async () => {
  narrow.addEventListener('change', measure);
  document.addEventListener('fullscreenchange', stayAwake);
  document.addEventListener('visibilitychange', stayAwake);
  minute = setInterval(() => { clockNow.value = Date.now(); }, 60_000);
  try {
    const r = await get('api/live/layouts');
    layouts.value = r.layouts;
    if (r.last) { open(r.last); layout.value = r.last.layout; } else editing.value = true;
  } catch (e) { if (!ended(e)) problem.value = t(`error.${e.code}`); }
  ready.value = true;
});
onBeforeUnmount(() => {
  narrow.removeEventListener('change', measure);
  document.removeEventListener('fullscreenchange', stayAwake);
  document.removeEventListener('visibilitychange', stayAwake);
  clearInterval(minute);
  clearTimeout(closing);
  awake?.release().catch(() => {});
});
const lateCamera = (c) => c.pieces || Boolean(room.shown[c.id]?.late);
const labelOf = (id, i) => t('live.box', { box: number(i + 1), camera: room.known.value.get(id)?.name ?? t('live.empty') });
</script>

<template>
  <div class="live">
    <h1 class="unseen">{{ t('page.live') }}</h1>
    <div class="card livebar">
      <template v-if="single">
        <button type="button" @click="go('live')"><ArrowLeft class="turns" :size="18" aria-hidden="true" />{{ t('live.back') }}</button>
      </template>
      <template v-else>
        <label>{{ t('live.layout') }}<select :value="layout ?? ''" @change="pick($event.target.value || null)"><option value="">{{ t('live.unsaved') }}</option><option v-for="l in layouts" :key="l.id" :value="l.id">{{ l.name }}{{ changed && l.id === layout ? ` ${t('live.changed')}` : '' }}</option></select></label>
        <div class="kinds"><span id="kinds">{{ t('live.boxes') }}</span>
          <div class="rates" dir="ltr" role="group" aria-labelledby="kinds"><button v-for="k in ['1', '4', '9', '16', '1+5']" :key="k" type="button" :aria-pressed="k === kind" @click="setKind(k)">{{ k }}</button></div></div>
      </template>
      <div class="end">
        <template v-if="editing && !single">
          <button v-if="saved" type="button" @click="removing.open()"><Trash2 :size="18" aria-hidden="true" />{{ t('live.remove') }}</button>
          <button v-if="changed" type="button" @click="saveSame"><Save :size="18" aria-hidden="true" />{{ t('action.save') }}</button>
          <button type="button" @click="askName"><Save :size="18" aria-hidden="true" />{{ t('live.saveAs') }}</button>
          <button type="button" class="primary" @click="edit(false)"><Check :size="18" aria-hidden="true" />{{ t('live.done') }}</button>
        </template>
        <template v-else>
          <button v-if="!single" type="button" @click="edit(true)"><Pencil :size="18" aria-hidden="true" />{{ t('live.edit') }}</button>
          <button type="button" class="primary" @click="full"><Maximize :size="18" aria-hidden="true" />{{ t('player.full') }}</button>
        </template>
      </div>
    </div>

    <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
    <p v-if="room.lost.value" class="notice bad" role="alert">{{ t('player.lost') }}</p>
    <p v-if="endsSoon" class="notice">{{ t('live.endsSoon', { time: when(room.until.value) }) }}</p>
    <p v-if="room.enough.value !== null && wanted.length > room.enough.value" class="notice row between"><span>{{ t(room.enough.value === 1 ? 'live.enoughOne' : 'live.enough', { count: number(room.enough.value) }) }}</span><button type="button" @click="room.again()">{{ t('live.again') }}</button></p>
    <p v-if="waiting" class="notice">{{ t('live.serverFull') }}</p>
    <p v-if="room.cameras.value?.length === 0" class="soft">{{ t('search.noCameras') }}</p>
    <p v-if="single && room.cameras.value && !room.known.value.has(single)" class="notice bad">{{ t('error.not-found') }}</p>

    <div class="room" :class="{ editing: editing && !single, phone }">
      <div ref="stage" class="wall" :style="{ '--columns': columns, '--rows': rows }">
        <div ref="grid" class="grid" dir="ltr" role="listbox" :aria-label="t('live.wall')" @keydown="key">
          <div v-for="id in films" v-show="!only || only === id" :key="id" class="box" :class="{ on: id === here[chosen] && !only && (size > 1 || editing), over: drag && drag.over === boxOf(id) }" :style="{ gridArea: area(Math.max(0, boxOf(id))) }"
            :dir="language === 'he' ? 'rtl' : 'ltr'" role="option" :data-box="boxOf(id)" :data-camera="id" :aria-selected="id === (only ?? here[chosen])" :aria-label="labelOf(id, Math.max(0, boxOf(id)))" :tabindex="id === (only ?? here[chosen]) ? 0 : -1"
            @click="only || (chosen = boxOf(id))" @dblclick="enlarge" @pointerdown="$event.pointerType === 'mouse' && grab($event, id)">
            <LiveBox :camera="room.known.value.get(id)" :picture="room.shown[id]" :lost="room.lost.value" :sound="audible === id" :editing="editing && !single" @video="room.attach(id, $event)" @gone="room.detach(id)" @grab="$event.pointerType !== 'mouse' && grab($event, id)" />
          </div>
          <div v-for="i in empty" :key="`empty-${i}`" class="box none" :class="{ on: i === chosen, over: drag && drag.over === i }" :style="{ gridArea: area(i) }" :dir="language === 'he' ? 'rtl' : 'ltr'" role="option" :data-box="i" :aria-selected="i === chosen" :aria-label="labelOf(null, i)" :tabindex="i === chosen ? 0 : -1" @click="editing ? add(i) : (chosen = i)">
            <span v-if="editing" class="mid"><Plus :size="26" aria-hidden="true" />{{ t('live.add') }}</span><span v-else class="mid">{{ t('live.empty') }}</span>
          </div>
        </div>
      </div>
      <aside v-if="editing && !single"><CameraList ref="list" :cameras="room.cameras.value ?? []" :used="here" :late="lateCamera" @choose="choose" @grab="grab" /></aside>
    </div>

    <div v-if="current || (editing && !single)" class="card act">
      <strong v-if="current"><bdi>{{ current.name }}</bdi></strong>
      <template v-if="editing && !single">
        <span class="soft">{{ t('live.hint') }}<template v-if="kept.length"> {{ t('live.kept', { count: number(kept.length) }) }}</template></span>
        <button v-if="current" type="button" @click="clear(chosen)"><X :size="18" aria-hidden="true" />{{ t('live.takeOut') }}</button>
      </template>
      <template v-else>
        <button v-if="may('playback.view')" type="button" @click="recordings"><History :size="18" aria-hidden="true" />{{ t('live.recordings') }}</button>
        <button v-if="!single && (size > 1 || large)" type="button" @click="enlarge"><component :is="large ? Shrink : Expand" :size="18" aria-hidden="true" />{{ t(large ? 'live.smaller' : 'live.larger') }}</button>
        <button v-if="picture?.sound" type="button" :aria-pressed="sound" @click="sound = !sound"><component :is="sound ? Volume2 : VolumeX" :size="18" aria-hidden="true" />{{ t(sound ? 'player.mute' : 'player.unmute') }}</button>
      </template>
    </div>

    <p v-if="drag" class="dragged" :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"><bdi>{{ room.known.value.get(drag.id)?.name }}</bdi></p>
  </div>

  <FormDialog ref="naming" :title="t('live.saveAs')" :save="() => save(null, name)">
    <FieldLine name="name" texts="layout" :label="t('live.name')" :issues="issues"><input v-model="name" maxlength="60" required dir="auto" autocomplete="off"></FieldLine>
  </FormDialog>
  <FormDialog ref="removing" danger action="live.remove" :title="t('live.remove')" :save="remove"><p v-if="saved">{{ t('live.removeAsk') }} <strong><bdi>{{ saved.name }}</bdi></strong></p></FormDialog>
</template>
