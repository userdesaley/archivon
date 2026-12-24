<script setup>
import { computed } from 'vue';
import { t } from '../lib/store.js';

// A text with values in it. Each value stays in one piece, or numbers and units would be reversed inside Hebrew.
const props = defineProps({ name: { type: String, required: true }, values: { type: Object, required: true } });
const pieces = computed(() => t(props.name).split(/(\{\w+\})/).map((p) => {
  const key = p.match(/^\{(\w+)\}$/)?.[1];
  return key ? { value: String(props.values[key] ?? '') } : { text: p };
}));
</script>

<template><span><template v-for="(p, i) in pieces" :key="i"><bdi v-if="p.value !== undefined" :class="{ whole: /^[\d.,:/\s%A-Z-]+$/.test(p.value) }">{{ p.value }}</bdi><template v-else>{{ p.text }}</template></template></span></template>
