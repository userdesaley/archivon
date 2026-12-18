<script setup>
// The shapes used for health everywhere in the product, so a state never depends on colour alone.
defineProps({ look: { type: String, required: true }, text: { type: String, required: true } });
</script>

<template>
  <p class="state" :data-look="look">
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="none">
      <circle v-if="look === 'healthy'" cx="8" cy="8" r="6" fill="currentColor" />
      <polygon v-else-if="look === 'degraded'" points="8,2 15,14 1,14" fill="currentColor" />
      <polyline v-else-if="look === 'unstable'" points="1,10 5,4 9,12 15,5" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" />
      <rect v-else-if="look === 'offline'" x="2" y="2" width="12" height="12" rx="2" fill="currentColor" />
      <circle v-else cx="8" cy="8" r="6" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2" />
    </svg>
    <span>{{ text }}</span>
  </p>
</template>
