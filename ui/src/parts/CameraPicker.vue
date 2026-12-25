<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { t } from '../lib/store.js';

// A text field with a list, as in the pattern "combobox" of the W3C, because a hundred cameras are too many to scroll.
const props = defineProps({ cameras: { type: Array, required: true } });
const emit = defineEmits(['open']);
const chosen = defineModel({ type: String, default: '' });
const input = ref(null);
const text = ref('');
const open = ref(false);
const active = ref(0);

const nameOf = (id) => props.cameras.find((c) => c.id === id)?.name ?? '';
// A newer list may arrive while somebody types. What was typed stays then.
watch(chosen, () => { text.value = nameOf(chosen.value); }, { immediate: true });
watch(() => props.cameras, (now, before) => { if (!open.value || text.value === (before.find((c) => c.id === chosen.value)?.name ?? '')) text.value = nameOf(chosen.value); });
const found = computed(() => {
  const words = text.value === nameOf(chosen.value) ? [] : text.value.toLowerCase().split(/\s+/).filter(Boolean);
  const fit = props.cameras.filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
  return [...fit.filter((c) => !c.removed), ...fit.filter((c) => c.removed)];
});
function show() { if (!open.value) emit('open'); open.value = true; active.value = Math.max(0, found.value.findIndex((c) => c.id === chosen.value)); }
function choose(c) { if (c) { chosen.value = c.id; text.value = c.name; } open.value = false; }
function leave() { open.value = false; text.value = nameOf(chosen.value); }
async function key(e) {
  if (e.key === 'Escape') { if (open.value) { e.stopPropagation(); leave(); } return; }
  if (e.key === 'Enter') { if (open.value) { e.preventDefault(); choose(found.value[active.value]); } return; }
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  if (!open.value) show(); else active.value = (active.value + step + found.value.length) % Math.max(1, found.value.length);
  await nextTick();
  document.getElementById(`camera-${active.value}`)?.scrollIntoView({ block: 'nearest' });
}
defineExpose({ focus: () => { input.value.focus(); input.value.select(); } });
</script>

<template>
  <div class="picker">
    <label for="camera">{{ t('search.camera') }}</label>
    <input id="camera" ref="input" v-model="text" role="combobox" autocomplete="off" spellcheck="false" dir="auto" aria-controls="camera-list" aria-autocomplete="list" :aria-expanded="open"
      :aria-activedescendant="open && found.length ? `camera-${active}` : undefined" :placeholder="t('search.cameraHint')" @focus="show" @click="show" @blur="leave" @input="open = true; active = 0" @keydown="key">
    <ul v-show="open" id="camera-list" role="listbox" :aria-label="t('search.camera')">
      <li v-for="(c, i) in found" :id="`camera-${i}`" :key="c.id" role="option" :aria-selected="c.id === chosen" :class="{ active: i === active }" @mousedown.prevent="choose(c)"><bdi>{{ c.name }}</bdi><span v-if="c.removed" class="soft"> · {{ t('search.removed') }}</span></li>
      <li v-if="!found.length" class="soft">{{ t('search.noCamera') }}</li>
    </ul>
  </div>
</template>
