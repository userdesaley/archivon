<script setup>
import { computed, onMounted, ref } from 'vue';
import { Check, Plus } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { ended, roleName, say, session, t } from '../lib/store.js';
import FormDialog from '../parts/FormDialog.vue';

const roles = ref(null);
const permissions = ref([]);
const groups = ref([]);
const form = ref({ permissions: [], groups: [] });
const editing = ref(null);
const removing = ref(null);
const BUILT_IN = ['administrator', 'superuser', 'user'];
const areas = computed(() => Object.entries(Object.groupBy(permissions.value, (p) => p.split('.')[0])));
const admin = computed(() => session.user.role === 'administrator');

async function load() { try { const r = await get('api/roles'); roles.value = r.roles; permissions.value = r.permissions; groups.value = r.groups; } catch (e) { ended(e); } }
onMounted(load);
function open(role) {
  form.value = role ? { id: role.id, name: role.name, permissions: [...role.permissions], all: role.groups === null, groups: [...(role.groups ?? [])] } : { name: '', permissions: ['playback.view'], all: true, groups: [] };
  editing.value.open();
}
const choices = computed(() => [...new Set([...groups.value, ...form.value.groups])].sort());
async function save() { const { id, name, all } = form.value; await post('api/roles/save', { id, name, permissions: form.value.permissions, groups: all ? null : form.value.groups }); say('roles.saved'); await load(); }
async function remove() { await post('api/roles/remove', { id: form.value.id }); say('roles.removed'); await load(); }
</script>

<template>
  <div class="row between"><h1>{{ t('page.roles') }}</h1><button v-if="admin" type="button" class="primary" @click="open(null)"><Plus :size="18" aria-hidden="true" />{{ t('roles.add') }}</button></div>
  <p class="soft">{{ t('roles.about') }}</p>
  <div v-if="roles" class="card scroll" tabindex="0" role="region" :aria-label="t('page.roles')">
    <table class="matrix">
      <thead><tr><th scope="col">{{ t('roles.permission') }}</th><th v-for="r in roles" :key="r.id" scope="col"><bdi>{{ roleName(r) }}</bdi></th></tr></thead>
      <tbody>
        <tr><th scope="row">{{ t('roles.cameras') }}</th><td v-for="r in roles" :key="r.id"><bdi>{{ r.groups === null ? t('roles.all') : r.groups.join(', ') || t('roles.none') }}</bdi></td></tr>
        <template v-for="[area, list] in areas" :key="area">
          <tr v-for="p in list" :key="p"><th scope="row">{{ t(`permission.${p}`) }}</th><td v-for="r in roles" :key="r.id"><Check v-if="r.permissions.includes(p)" :size="18" :aria-label="t('value.yes')" /><span v-else class="soft" :aria-label="t('value.no')">—</span></td></tr>
        </template>
        <tr v-if="admin"><th scope="row"><span class="unseen">{{ t('action.actions') }}</span></th><td v-for="r in roles" :key="r.id"><button v-if="r.id !== 'administrator'" type="button" @click="open(r)">{{ t('action.change') }}</button></td></tr>
      </tbody>
    </table>
  </div>
  <FormDialog ref="editing" wide :title="form.id ? `${t('action.change')}: ${roleName(form)}` : t('roles.add')" :save="save">
    <label v-if="!BUILT_IN.includes(form.id)">{{ t('roles.name') }}<input v-model="form.name" required maxlength="60" dir="auto"></label>
    <fieldset v-for="[area, list] in areas" :key="area"><legend>{{ t(`area.${area}`) }}</legend><label v-for="p in list" :key="p" class="check"><input v-model="form.permissions" type="checkbox" :value="p">{{ t(`permission.${p}`) }}</label></fieldset>
    <fieldset><legend>{{ t('roles.cameras') }}</legend>
      <label class="check"><input v-model="form.all" type="checkbox">{{ t('roles.all') }}</label>
      <template v-if="!form.all"><label v-for="g in choices" :key="g" class="check"><input v-model="form.groups" type="checkbox" :value="g"><bdi>{{ g }}</bdi></label><p v-if="!choices.length" class="soft">{{ t('roles.noGroups') }}</p></template>
    </fieldset>
    <button v-if="form.id && !BUILT_IN.includes(form.id)" type="button" @click="editing.close(); removing.open()">{{ t('roles.remove') }}</button>
  </FormDialog>
  <FormDialog ref="removing" danger action="roles.remove" :title="`${t('roles.remove')}: ${form.name}`" :save="remove"><p>{{ t('roles.removeAsk') }}</p></FormDialog>
</template>
