<script setup>
import { computed, ref } from 'vue';
import { GripVertical } from '@lucide/vue';
import { LOOK_OF_CAMERA } from '../lib/looks.js';
import { t } from '../lib/store.js';
import StateMark from './StateMark.vue';

// The cameras to choose from while the Live screen is being arranged.
const props = defineProps({ cameras: { type: Array, required: true }, used: { type: Array, required: true }, late: { type: Function, required: true } });
const emit = defineEmits(['choose', 'grab']);
const text = ref('');
const group = ref('');
const field = ref(null);
const groups = computed(() => [...new Set(props.cameras.flatMap((c) => c.groups))].sort());
const found = computed(() => {
  const words = text.value.toLowerCase().split(/\s+/).filter(Boolean);
  return props.cameras.filter((c) => (!group.value || c.groups.includes(group.value)) && words.every((w) => c.name.toLowerCase().includes(w)));
});
defineExpose({ focus: () => field.value.focus() });
</script>

<template>
  <section class="card" :aria-label="t('live.cameras')">
    <h2>{{ t('live.cameras') }}</h2>
    <label>{{ t('search.camera') }}<input ref="field" v-model="text" type="search" dir="auto" autocomplete="off" spellcheck="false"></label>
    <label v-if="groups.length">{{ t('live.group') }}<select v-model="group"><option value="">{{ t('live.allGroups') }}</option><option v-for="g in groups" :key="g" :value="g">{{ g }}</option></select></label>
    <ul class="choices">
      <li v-for="c in found" :key="c.id"><button type="button" class="quiet" @click="emit('choose', c.id)" @pointerdown="emit('grab', $event, c.id)">
        <GripVertical class="grip" :size="16" aria-hidden="true" /><bdi>{{ c.name }}</bdi>
        <span v-if="late(c)" class="tag">{{ t('live.late') }}</span>
        <StateMark v-if="!['healthy', 'unknown'].includes(c.state)" :look="LOOK_OF_CAMERA[c.state] ?? 'unknown'" :text="t(`state.${c.state}`)" />
        <span v-if="used.includes(c.id)" class="soft">{{ t('live.used') }}</span>
      </button></li>
      <li v-if="!found.length" class="soft">{{ t('search.noCamera') }}</li>
    </ul>
  </section>
</template>
