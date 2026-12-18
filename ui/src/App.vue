<script setup>
import { computed, onMounted, ref, watchEffect } from 'vue';
import { Activity, CirclePlay, KeyRound, Languages, LogOut, Moon, Sun } from '@lucide/vue';
import LoginPage from './pages/LoginPage.vue';
import PlaybackPage from './pages/PlaybackPage.vue';
import StatusPage from './pages/StatusPage.vue';
import PasswordDialog from './parts/PasswordDialog.vue';
import { findSession, go, language, linkTo, may, place, productName, session, signOut, switchLanguage, switchTheme, t, theme } from './lib/store.js';

const PAGES = [
  { id: 'playback', permission: 'playback.view', icon: CirclePlay, component: PlaybackPage },
  { id: 'status', permission: 'health.view', icon: Activity, component: StatusPage },
];
const pages = computed(() => PAGES.filter((p) => may(p.permission)));
const page = computed(() => pages.value.find((p) => p.id === place.page) ?? pages.value[0] ?? null);
const password = ref(null);

onMounted(findSession);
watchEffect(() => {
  const title = session.user && page.value ? t(`page.${page.value.id}`) : t('login.title');
  document.title = productName.value ? `${title} – ${productName.value}` : title;
});
async function leave() { try { await signOut(); } catch { session.user = null; } }
</script>

<template>
  <div v-if="!session.ready" class="loading" aria-busy="true"></div>
  <LoginPage v-else-if="!session.user" />
  <div v-else class="shell">
    <header class="side">
      <p class="brand"><img :src="`${linkTo('')}logo.svg`" alt="" width="36" height="36"><span>{{ productName }}</span></p>
      <nav :aria-label="t('nav.label')">
        <a v-for="p in pages" :key="p.id" :href="linkTo(p.id)" :aria-current="p === page ? 'page' : undefined" @click.exact.prevent="go(p.id)">
          <component :is="p.icon" :size="20" aria-hidden="true" /><span>{{ t(`page.${p.id}`) }}</span>
        </a>
      </nav>
      <div class="me">
        <p><bdi>{{ session.user.name }}</bdi></p>
        <button type="button" class="quiet" @click="password.open()"><KeyRound :size="18" aria-hidden="true" /><span>{{ t('me.password') }}</span></button>
        <button type="button" class="quiet" @click="switchLanguage"><Languages :size="18" aria-hidden="true" /><span :lang="language === 'he' ? 'en' : 'he'">{{ t('action.language') }}</span></button>
        <button type="button" class="quiet" @click="switchTheme"><component :is="theme === 'light' ? Moon : Sun" :size="18" aria-hidden="true" /><span>{{ t(theme === 'light' ? 'action.themeDark' : 'action.themeLight') }}</span></button>
        <button type="button" class="quiet" @click="leave"><LogOut :size="18" aria-hidden="true" /><span>{{ t('me.signOut') }}</span></button>
      </div>
    </header>
    <main>
      <component :is="page.component" v-if="page" />
      <p v-else>{{ t('error.not-allowed') }}</p>
    </main>
    <PasswordDialog ref="password" />
  </div>
</template>
