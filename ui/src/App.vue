<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { Bell, Cctv, CirclePlay, HardDrive, Info, KeyRound, Languages, LayoutDashboard, LogOut, Menu, MonitorPlay, Moon, ScrollText, Settings, ShieldCheck, Stethoscope, Sun, Users } from '@lucide/vue';
import AboutPage from './pages/AboutPage.vue';
import AlertsPage from './pages/AlertsPage.vue';
import AuditPage from './pages/AuditPage.vue';
import CameraPage from './pages/CameraPage.vue';
import CamerasPage from './pages/CamerasPage.vue';
import DiagnosticsPage from './pages/DiagnosticsPage.vue';
import LivePage from './pages/LivePage.vue';
import LoginPage from './pages/LoginPage.vue';
import NewPasswordPage from './pages/NewPasswordPage.vue';
import OverviewPage from './pages/OverviewPage.vue';
import PlaybackPage from './pages/PlaybackPage.vue';
import RolesPage from './pages/RolesPage.vue';
import SettingsPage from './pages/SettingsPage.vue';
import StoragePage from './pages/StoragePage.vue';
import UsersPage from './pages/UsersPage.vue';
import PasswordDialog from './parts/PasswordDialog.vue';
import { countAlerts, findSession, go, language, linkTo, logoVersion, may, message, number, place, productName, session, signOut, switchLanguage, switchTheme, t, theme, unchecked } from './lib/store.js';

const PAGES = [
  { id: 'overview', area: 'watch', permission: 'health.view', icon: LayoutDashboard, component: OverviewPage },
  { id: 'live', area: 'watch', permission: 'live.view', icon: MonitorPlay, component: LivePage },
  { id: 'playback', area: 'watch', permission: 'playback.view', icon: CirclePlay, component: PlaybackPage },
  { id: 'alerts', area: 'watch', permission: 'alerts.view', icon: Bell, component: AlertsPage },
  { id: 'camera', under: 'overview', permission: 'health.view', component: CameraPage },
  { id: 'cameras', area: 'manage', permission: 'sources.view', icon: Cctv, component: CamerasPage },
  { id: 'storage', area: 'manage', permission: 'storage.view', icon: HardDrive, component: StoragePage },
  { id: 'users', area: 'manage', permission: 'users.view', icon: Users, component: UsersPage },
  { id: 'roles', area: 'manage', permission: 'users.view', icon: ShieldCheck, component: RolesPage },
  { id: 'audit', area: 'manage', permission: 'audit.view', icon: ScrollText, component: AuditPage },
  { id: 'settings', area: 'manage', permission: 'config.view', icon: Settings, component: SettingsPage },
  { id: 'diagnostics', area: 'manage', permission: 'system.diagnostics', icon: Stethoscope, component: DiagnosticsPage },
  { id: 'about', component: AboutPage },                           // for everybody, linked below the menu
];
const pages = computed(() => PAGES.filter((p) => !p.permission || may(p.permission)));
const page = computed(() => pages.value.find((p) => p.id === place.page) ?? pages.value.find((p) => p.permission) ?? null);
const areas = computed(() => Object.entries(Object.groupBy(pages.value.filter((p) => p.area), (p) => p.area)));
const password = ref(null);
const menu = ref(false);                                          // only on narrow screens, where the menu is closed at first
function open(p) { menu.value = false; go(p.id); }

onMounted(findSession);
let counting;
watch(() => session.user?.id, (id) => { clearInterval(counting); if (id && !session.user.mustChange) { countAlerts(); counting = setInterval(countAlerts, 15_000); } });
onBeforeUnmount(() => clearInterval(counting));
watchEffect(() => {
  const title = session.user && page.value ? t(`page.${page.value.id}`) : t('login.title');
  document.title = productName.value ? `${title} – ${productName.value}` : title;
});
async function leave() { try { await signOut(); } catch { session.user = null; } }
</script>

<template>
  <div v-if="!session.ready" class="loading" aria-busy="true"></div>
  <LoginPage v-else-if="!session.user" />
  <NewPasswordPage v-else-if="session.user.mustChange" />
  <div v-else class="shell">
    <header class="side">
      <p class="brand"><img :src="`${linkTo('')}logo?v=${logoVersion}`" alt="" width="36" height="36"><span>{{ productName }}</span></p>
      <button type="button" class="menu" :aria-expanded="menu" aria-controls="menu" @click="menu = !menu"><Menu :size="20" aria-hidden="true" />{{ t('nav.label') }}<span v-if="unchecked" class="count" aria-hidden="true">{{ number(unchecked) }}</span></button>
      <nav id="menu" :class="{ open: menu }" :aria-label="t('nav.label')">
        <template v-for="[area, list] in areas" :key="area">
          <p v-if="areas.length > 1">{{ t(`nav.${area}`) }}</p>
          <a v-for="p in list" :key="p.id" :href="linkTo(p.id)" :aria-current="p === page ? 'page' : p.id === page.under ? 'true' : undefined" @click.exact.prevent="open(p)">
            <component :is="p.icon" :size="20" aria-hidden="true" /><span>{{ t(`page.${p.id}`) }}</span><span v-if="p.id === 'alerts' && unchecked" class="count" aria-hidden="true">{{ number(unchecked) }}</span><span v-if="p.id === 'alerts' && unchecked" class="unseen">, {{ t('nav.unchecked', { count: number(unchecked) }) }}</span>
          </a>
        </template>
      </nav>
      <div class="me" :class="{ open: menu }">
        <p><bdi>{{ session.user.name }}</bdi></p>
        <button type="button" class="quiet" @click="password.open()"><KeyRound :size="18" aria-hidden="true" /><span>{{ t('me.password') }}</span></button>
        <button type="button" class="quiet" @click="switchLanguage"><Languages :size="18" aria-hidden="true" /><span :lang="language === 'he' ? 'en' : 'he'">{{ t('action.language') }}</span></button>
        <button type="button" class="quiet" @click="switchTheme"><component :is="theme === 'light' ? Moon : Sun" :size="18" aria-hidden="true" /><span>{{ t(theme === 'light' ? 'action.themeDark' : 'action.themeLight') }}</span></button>
        <button type="button" class="quiet" @click="open({ id: 'about' })"><Info :size="18" aria-hidden="true" /><span>{{ t('page.about') }}</span></button>
        <button type="button" class="quiet" @click="leave"><LogOut :size="18" aria-hidden="true" /><span>{{ t('me.signOut') }}</span></button>
      </div>
    </header>
    <main>
      <component :is="page.component" v-if="page" />
      <p v-else>{{ t('error.not-allowed') }}</p>
    </main>
    <p class="toast" role="status"><span v-if="message" :class="['notice', { bad: message.bad }]">{{ t(message.text, message.values) }}</span></p>
    <PasswordDialog ref="password" />
  </div>
</template>
