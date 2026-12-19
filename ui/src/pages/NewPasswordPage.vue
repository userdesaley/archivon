<script setup>
import { ref } from 'vue';
import { Languages, LogOut } from '@lucide/vue';
import { post } from '../lib/api.js';
import { ended, linkTo, logoVersion, productName, say, session, signOut, switchLanguage, t } from '../lib/store.js';

// For somebody whose password was only good for coming in once. Nothing else is possible before.
const form = ref({ before: '', after: '', again: '' });
const problem = ref(null);
const busy = ref(false);
async function submit() {
  if (form.value.after !== form.value.again) { problem.value = t('error.password-different'); return; }
  busy.value = true;
  problem.value = null;
  try {
    await post('api/password', { before: form.value.before, after: form.value.after });
    session.user = null;
    say('newPassword.done');
  } catch (e) { if (!ended(e)) problem.value = t(`error.${e.code}`, { minutes: Math.ceil((e.waitS ?? 0) / 60) }); }
  busy.value = false;
}
async function leave() { try { await signOut(); } catch { session.user = null; } }
</script>

<template>
  <main class="login">
    <form @submit.prevent="submit">
      <img :src="`${linkTo('')}logo?v=${logoVersion}`" alt="" width="64" height="64">
      <h1>{{ productName }}</h1>
      <h2>{{ t('newPassword.title') }}</h2>
      <p class="soft">{{ t('newPassword.about') }}</p>
      <input type="text" name="username" autocomplete="username" :value="session.user.username" class="unseen" readonly tabindex="-1" aria-hidden="true">
      <label>{{ t('password.before') }}<input v-model="form.before" name="before" type="password" autocomplete="current-password" required dir="ltr" autofocus></label>
      <label>{{ t('password.after') }}<input v-model="form.after" name="after" type="password" autocomplete="new-password" minlength="10" required dir="ltr"></label>
      <label>{{ t('password.again') }}<input v-model="form.again" name="again" type="password" autocomplete="new-password" required dir="ltr"></label>
      <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
      <button type="submit" class="primary" :disabled="busy">{{ t('action.save') }}</button>
      <button type="button" class="quiet" @click="switchLanguage"><Languages :size="18" aria-hidden="true" />{{ t('action.language') }}</button>
      <button type="button" class="quiet" @click="leave"><LogOut :size="18" aria-hidden="true" />{{ t('me.signOut') }}</button>
    </form>
  </main>
</template>
