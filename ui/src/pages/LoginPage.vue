<script setup>
import { ref } from 'vue';
import { Languages } from '@lucide/vue';
import { findSession, linkTo, logoVersion, productName, session, signIn, switchLanguage, t } from '../lib/store.js';

const username = ref('');
const password = ref('');
const problem = ref(null);
const busy = ref(false);

async function submit() {
  busy.value = true;
  problem.value = null;
  try {
    await signIn(username.value, password.value);
  } catch (e) {
    problem.value = t(`error.${e.code}`, { minutes: Math.ceil((e.waitS ?? 0) / 60) });
    password.value = '';
  }
  busy.value = false;
}
</script>

<template>
  <main class="login">
    <form @submit.prevent="submit">
      <img :src="`${linkTo('')}logo?v=${logoVersion}`" alt="" width="64" height="64">
      <h1>{{ productName || t('login.title') }}</h1>
      <p v-if="session.problem" class="notice bad" role="alert">{{ t(`error.${session.problem}`) }} <button type="button" class="link" @click="findSession">{{ t('action.again') }}</button></p>
      <label>{{ t('login.username') }}<input v-model="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required dir="auto" autofocus></label>
      <label>{{ t('login.password') }}<input v-model="password" name="password" type="password" autocomplete="current-password" required dir="ltr"></label>
      <p v-if="problem" class="notice bad" role="alert">{{ problem }}</p>
      <button type="submit" class="primary" :disabled="busy">{{ t('login.submit') }}</button>
      <button type="button" class="quiet" @click="switchLanguage"><Languages :size="18" aria-hidden="true" />{{ t('action.language') }}</button>
    </form>
  </main>
</template>
