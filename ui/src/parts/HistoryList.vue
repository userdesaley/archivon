<script setup>
import { onMounted, ref } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { get, post } from '../lib/api.js';
import { ended, may, say, t, when } from '../lib/store.js';
import FormDialog from './FormDialog.vue';

// Who changed what, with a button that brings an earlier version back.
const props = defineProps({ path: { type: String, required: true }, version: { type: String, default: null }, manage: { type: String, required: true }, fields: { type: String, required: true } });
const emit = defineEmits(['changed']);
const changes = ref(null);
const chosen = ref(null);
const dialog = ref(null);

async function load(before) {
  try {
    const r = await get(`${props.path}/history${before ? `?before=${before}` : ''}`);
    changes.value = before ? [...changes.value, ...r.changes] : r.changes;
  } catch (e) { if (!ended(e)) changes.value ??= []; }
}
onMounted(load.bind(null, null));
defineExpose({ load: () => load(null) });
const show = (v) => (v === null ? '—' : v === true ? t('value.yes') : v === false ? t('value.no') : Array.isArray(v) ? v.join(', ') || '—' : String(v));
const nameOf = (field) => { const k = `${props.fields}.${field}`; return t(k) === k ? field : t(k); };
function ask(c) { chosen.value = c; dialog.value.open(); }
async function bringBack() { await post(`${props.path}/bring-back`, { id: chosen.value.id, version: props.version }); say('history.done'); emit('changed'); await load(); }
</script>

<template>
  <details class="card history">
    <summary><ChevronDown :size="18" aria-hidden="true" />{{ t('history.title') }}</summary>
    <p v-if="changes && !changes.length" class="soft">{{ t('history.none') }}</p>
    <ol v-else-if="changes">
      <li v-for="(c, i) in changes" :key="c.id">
        <p><bdi class="mono" dir="ltr">{{ when(c.at) }}</bdi> · <bdi>{{ c.outside ? t('history.outside') : c.username }}</bdi></p>
        <ul>
          <li v-for="x in c.changes" :key="x.id">
            <strong v-if="x.name"><bdi>{{ x.name }}</bdi>: {{ t(`history.${x.what}`) }}</strong>
            <span v-for="f in x.fields" :key="f.field" class="soft"><template v-if="f.field === 'password'">{{ t('history.password') }}</template><template v-else>{{ nameOf(f.field) }}: <bdi>{{ show(f.before) }}</bdi> {{ t('history.to') }} <bdi>{{ show(f.after) }}</bdi></template></span>
          </li>
        </ul>
        <button v-if="i > 0 && may(manage)" type="button" @click="ask(c)">{{ t('history.back') }}</button>
      </li>
    </ol>
    <button v-if="changes?.length && changes.length % 50 === 0" type="button" @click="load(changes.at(-1).id)">{{ t('action.more') }}</button>
    <FormDialog ref="dialog" :title="t('history.back')" action="history.back" :save="bringBack"><p>{{ t('history.ask') }}</p></FormDialog>
  </details>
</template>
