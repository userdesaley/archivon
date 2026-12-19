<script setup>
import { computed, onMounted, ref, watchEffect } from 'vue';
import { t } from '../lib/store.js';

// One field of a form with its label, a hint, and the mistake the server found in it.
const props = defineProps({ name: { type: String, required: true }, label: { type: String, required: true }, hint: { type: String, default: null }, issues: { type: Array, default: () => [] }, texts: { type: String, required: true } });
const line = ref(null);
const ready = ref(false);
const wrong = computed(() => props.issues.filter((i) => i.field === props.name).map((i) => {
  const own = `wrong.${props.texts}.${props.name}.${i.code}`;
  return t(own) === own ? t(`wrong.${i.code}`) : t(own);
}));
onMounted(() => { ready.value = true; });
watchEffect(() => { const bad = wrong.value.length > 0; if (ready.value) line.value.querySelector('input, select')?.setAttribute('aria-invalid', bad); });
</script>

<template>
  <label ref="line">{{ label }}<slot /><span v-if="hint" class="soft">{{ hint }}</span><span v-for="w in wrong" :key="w" class="wrong">{{ w }}</span></label>
</template>
