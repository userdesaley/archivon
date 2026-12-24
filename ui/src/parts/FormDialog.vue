<script setup>
import { ref, useId } from 'vue';
import { ended, t } from '../lib/store.js';

// A window with a form. `save` does the work; what it throws is shown, and the window stays open.
const props = defineProps({ title: { type: String, required: true }, save: { type: Function, required: true }, action: { type: String, default: 'action.save' }, danger: Boolean, wide: Boolean, blocked: Boolean });
const emit = defineEmits(['closed']);
const dialog = ref(null);
const problem = ref(null);
const busy = ref(false);
const id = useId();

function open() { problem.value = null; busy.value = false; dialog.value.showModal(); }
function close() { dialog.value.close(); }
async function submit() {
  busy.value = true;
  problem.value = null;
  try {
    if (await props.save() !== false) close();
  } catch (e) {
    if (ended(e)) close(); else problem.value = t(`error.${e.code ?? 'failed'}`);
  }
  busy.value = false;
}
defineExpose({ open, close });
</script>

<template>
  <dialog ref="dialog" :class="{ wide }" :aria-labelledby="id" @close="emit('closed')">
    <form @submit.prevent="submit">
      <h2 :id="id">{{ title }}</h2>
      <slot />
      <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
      <div class="row"><button type="submit" :class="danger ? 'danger' : 'primary'" :disabled="busy || blocked">{{ t(action) }}</button><button type="button" @click="close">{{ t('action.cancel') }}</button></div>
    </form>
  </dialog>
</template>
