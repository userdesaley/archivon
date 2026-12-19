<script setup>
import { onMounted, ref } from 'vue';
import { UserPlus } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { ended, may, roleName, say, session, t, when } from '../lib/store.js';
import FormDialog from '../parts/FormDialog.vue';

const users = ref(null);
const roles = ref([]);
const form = ref({});
const adding = ref(null);
const editing = ref(null);
const password = ref(null);

async function load() { try { const r = await get('api/users'); users.value = r.users; roles.value = r.roles; } catch (e) { ended(e); } }
onMounted(load);
const nameOfRole = (id) => roleName(roles.value.find((r) => r.id === id) ?? { id, name: id });
function open(dialog, values) { form.value = values; dialog.open(); }
const done = async (text) => { say(text); await load(); };
async function add() { await post('api/users/add', form.value); await done('users.added'); }
async function change() { const { username, role, disabled } = form.value; await post('api/users/change', { username, role, disabled }); await done('users.changed'); }
async function setPassword() { await post('api/users/password', { username: form.value.username, password: form.value.password, mustChange: form.value.mustChange }); await done('users.passwordSet'); }
async function signOut(u) { try { await post('api/users/sign-out', { username: u.username }); say('users.signedOut'); } catch (e) { if (!ended(e)) say(`error.${e.code}`, true); } }
</script>

<template>
  <div class="row between"><h1>{{ t('page.users') }}</h1><button v-if="may('users.manage')" type="button" class="primary" @click="open(adding, { username: '', name: '', password: '', role: 'user', mustChange: true })"><UserPlus :size="18" aria-hidden="true" />{{ t('users.add') }}</button></div>
  <table v-if="users" class="card">
    <thead><tr><th scope="col">{{ t('login.username') }}</th><th scope="col">{{ t('users.name') }}</th><th scope="col">{{ t('users.role') }}</th><th scope="col">{{ t('users.state') }}</th><th scope="col">{{ t('users.since') }}</th><th v-if="may('users.manage')" scope="col"><span class="unseen">{{ t('action.actions') }}</span></th></tr></thead>
    <tbody>
      <tr v-for="u in users" :key="u._id">
        <th scope="row"><bdi>{{ u.username }}</bdi></th>
        <td :data-label="t('users.name')"><bdi>{{ u.name }}</bdi></td>
        <td :data-label="t('users.role')"><bdi>{{ nameOfRole(u.role) }}</bdi></td>
        <td :data-label="t('users.state')">{{ t(u.disabled ? 'users.disabled' : u.mustChange ? 'users.waiting' : 'users.active') }}</td>
        <td :data-label="t('users.since')"><bdi dir="ltr" class="mono">{{ when(u.createdAt, false) }}</bdi></td>
        <td v-if="may('users.manage')" class="main"><div class="row">
          <button type="button" :disabled="u._id === session.user.id" @click="open(editing, { username: u.username, role: u.role, disabled: u.disabled })">{{ t('action.change') }}</button>
          <button type="button" @click="open(password, { username: u.username, password: '', mustChange: u._id !== session.user.id })">{{ t('users.password') }}</button>
          <button type="button" @click="signOut(u)">{{ t('users.signOut') }}</button>
        </div></td>
      </tr>
    </tbody>
  </table>
  <FormDialog ref="adding" :title="t('users.add')" :save="add">
    <label>{{ t('login.username') }}<input v-model="form.username" required dir="auto" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label>{{ t('users.name') }}<input v-model="form.name" dir="auto" autocomplete="off"></label>
    <label>{{ t('users.role') }}<select v-model="form.role"><option v-for="r in roles" :key="r.id" :value="r.id">{{ roleName(r) }}</option></select></label>
    <label>{{ t('users.firstPassword') }}<input v-model="form.password" type="password" required minlength="10" dir="ltr" autocomplete="new-password"></label>
    <label class="check"><input v-model="form.mustChange" type="checkbox">{{ t('users.mustChange') }}</label>
    <p class="soft">{{ t('users.tell') }}</p>
  </FormDialog>
  <FormDialog ref="editing" :title="`${t('action.change')}: ${form.username}`" :save="change">
    <label>{{ t('users.role') }}<select v-model="form.role"><option v-for="r in roles" :key="r.id" :value="r.id">{{ roleName(r) }}</option></select></label>
    <label class="check"><input v-model="form.disabled" type="checkbox">{{ t('users.disable') }}</label>
  </FormDialog>
  <FormDialog ref="password" :title="`${t('users.password')}: ${form.username}`" :save="setPassword">
    <label>{{ t('password.after') }}<input v-model="form.password" type="password" required minlength="10" dir="ltr" autocomplete="new-password"></label>
    <label v-if="form.username !== session.user.username" class="check"><input v-model="form.mustChange" type="checkbox">{{ t('users.mustChange') }}</label>
    <p class="soft">{{ t('users.passwordNote') }}</p>
  </FormDialog>
</template>
