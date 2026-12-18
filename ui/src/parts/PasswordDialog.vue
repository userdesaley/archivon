<script setup>
import { ref } from 'vue';
import { post } from '../lib/api.js';
import { ended, session, t } from '../lib/store.js';

const dialog = ref(null);
const form = ref({ before: '', after: '', again: '' });
const problem = ref(null);

function open() { form.value = { before: '', after: '', again: '' }; problem.value = null; dialog.value.showModal(); }
async function submit() {
  if (form.value.after !== form.value.again) { problem.value = t('error.password-different'); return; }
  try {
    await post('api/password', { before: form.value.before, after: form.value.after });
    dialog.value.close();
    session.user = null;
  } catch (e) {
    if (!ended(e)) problem.value = t(`error.${e.code}`, { minutes: Math.ceil((e.waitS ?? 0) / 60) });
  }
}
defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" aria-labelledby="password-title">
    <form @submit.prevent="submit">
      <h2 id="password-title">{{ t('me.password') }}</h2>
      <p class="soft">{{ t('password.rules') }}</p>
      <label>{{ t('password.before') }}<input v-model="form.before" type="password" autocomplete="current-password" required dir="ltr"></label>
      <label>{{ t('password.after') }}<input v-model="form.after" type="password" autocomplete="new-password" minlength="10" required dir="ltr"></label>
      <label>{{ t('password.again') }}<input v-model="form.again" type="password" autocomplete="new-password" required dir="ltr"></label>
      <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
      <div class="row"><button type="submit" class="primary">{{ t('action.save') }}</button><button type="button" @click="dialog.close()">{{ t('action.cancel') }}</button></div>
    </form>
  </dialog>
</template>
