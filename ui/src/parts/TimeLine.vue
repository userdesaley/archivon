<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Minus, Plus } from '@lucide/vue';
import { spansOf, ticks } from '../lib/spans.js';
import { clock } from '../lib/time.js';
import { t } from '../lib/store.js';

const props = defineProps({
  segments: { type: Array, required: true }, from: { type: Number, required: true }, to: { type: Number, required: true },
  at: { type: Number, default: null }, writingSince: { type: Number, default: null }, now: { type: Number, required: true },
});
const emit = defineEmits(['seek']);
const KINDS = computed(() => ['ok', ...(props.segments.some((s) => s.kind === 'foreign') ? ['foreign'] : []), 'none', 'damaged', 'writing', 'deleted']);
const MOST = 48;

const view = ref(null);
const width = ref(800);
const zoom = ref(1);
const hover = ref(null);
const drag = ref(null);
let observer;
onMounted(() => { observer = new ResizeObserver(() => { width.value = view.value?.clientWidth ?? 800; }); observer.observe(view.value); });
onBeforeUnmount(() => observer.disconnect());

const inner = computed(() => width.value * zoom.value);
const percent = (ms) => ((ms - props.from) / (props.to - props.from)) * 100;
const spans = computed(() => spansOf(props.segments, props.from, props.to, props.writingSince, props.now));
const labels = computed(() => ticks(props.from, props.to, inner.value).map((ms) => ({ ms, text: clock(ms, (props.to - props.from) / inner.value < 120) })));
const shown = computed(() => drag.value ?? props.at);

const momentAt = (e) => { const r = view.value.firstElementChild.getBoundingClientRect(); return Math.min(props.to, Math.max(props.from, props.from + ((e.clientX - r.left) / r.width) * (props.to - props.from))); };
const kindAt = (ms) => spans.value.find((s) => ms >= s.start && ms < s.end)?.kind ?? (ms > props.now ? 'future' : 'none');
function down(e) { if (e.button !== 0) return; view.value.setPointerCapture(e.pointerId); drag.value = momentAt(e); }
function move(e) { hover.value = momentAt(e); if (drag.value !== null) drag.value = hover.value; }
function up() { if (drag.value === null) return; emit('seek', drag.value); drag.value = null; }

async function setZoom(z, centre = shown.value ?? (props.from + props.to) / 2) {
  zoom.value = Math.min(MOST, Math.max(1, z));
  await nextTick();
  view.value.scrollLeft = (percent(centre) / 100) * inner.value - width.value / 2;
}
function wheel(e) { if (e.ctrlKey) { e.preventDefault(); setZoom(zoom.value * (e.deltaY < 0 ? 1.5 : 1 / 1.5), momentAt(e)); } }
// The playhead is kept in sight while the video runs.
watch(() => props.at, (ms) => {
  if (ms === null || drag.value !== null || zoom.value === 1 || !view.value) return;
  const x = (percent(ms) / 100) * inner.value;
  if (x < view.value.scrollLeft || x > view.value.scrollLeft + width.value) view.value.scrollLeft = x - width.value * 0.1;
});
watch(() => [props.from, props.to], () => { zoom.value = 1; });
</script>

<template>
  <section class="card timeline" :aria-label="t('timeline.title')">
    <div class="row between">
      <h2>{{ t('timeline.title') }}</h2>
      <p class="soft" aria-hidden="true">
        <template v-if="hover !== null"><bdi dir="ltr" class="mono">{{ clock(hover) }}</bdi> · {{ t(`kind.${kindAt(hover)}`) }}</template>
      </p>
      <span class="row">
        <button type="button" class="icon" :aria-label="t('timeline.zoomOut')" :disabled="zoom === 1" @click="setZoom(zoom / 2)"><Minus :size="18" aria-hidden="true" /></button>
        <button type="button" class="icon" :aria-label="t('timeline.zoomIn')" :disabled="zoom === MOST" @click="setZoom(zoom * 2)"><Plus :size="18" aria-hidden="true" /></button>
      </span>
    </div>
    <!-- Time always runs from left to right, also in Hebrew. -->
    <div ref="view" class="view" dir="ltr" role="slider" tabindex="0" :aria-label="t('timeline.position')" :aria-valuemin="0" :aria-valuemax="Math.round((to - from) / 1000)"
      :aria-valuenow="Math.round(((shown ?? from) - from) / 1000)" :aria-valuetext="clock(shown ?? from)" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="drag = null" @pointerleave="hover = null" @wheel="wheel">
      <div class="track" :style="{ width: `${zoom * 100}%` }">
        <span v-for="l in labels" :key="l.ms" class="label mono" :style="{ left: `${percent(l.ms)}%` }">{{ l.text }}</span>
        <div class="band">
          <span v-for="s in spans" :key="`${s.kind}${s.start}`" :class="['span', s.kind]" :style="{ left: `${percent(s.start)}%`, width: `${percent(s.end) - percent(s.start)}%` }"></span>
          <span v-if="now > from && now < to" class="future" :style="{ left: `${percent(now)}%` }"></span>
        </div>
        <span v-if="shown !== null" class="playhead" :style="{ left: `${percent(shown)}%` }"></span>
      </div>
    </div>
    <ul class="legend">
      <li v-for="k in KINDS" :key="k"><span :class="['sample', k]"></span>{{ t(`kind.${k}`) }}</li>
    </ul>
  </section>
</template>
