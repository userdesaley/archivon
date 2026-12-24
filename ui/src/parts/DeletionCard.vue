<script setup>
import { computed, onMounted, ref } from 'vue';
import { get, post } from '../lib/api.js';
import { bytes, ended, number, say, t, when } from '../lib/store.js';
import FieldLine from './FieldLine.vue';
import FormDialog from './FormDialog.vue';
import PhraseText from './PhraseText.vue';

// The rules for deleting recordings automatically. Nothing is saved that deletes something before somebody saw how much.
const emit = defineEmits(['changed']);
const data = ref(null);
const editing = ref(null);
const form = ref({ on: false, days: 30, freePercent: 5, freeGb: 20, cameras: [] });
const issues = ref([]);
const seen = ref(null);                                           // the numbers, and the rules they are for
async function load() { try { data.value = await get('api/deletion'); } catch (e) { ended(e); } }
onMounted(load);

const rules = computed(() => ({ on: form.value.on, days: form.value.days, freePercent: form.value.freePercent, freeGb: form.value.freeGb, cameras: Object.fromEntries(form.value.cameras.filter((x) => x.id).map((x) => [x.id, x.days])) }));
const print = computed(() => JSON.stringify(rules.value));
const known = computed(() => seen.value?.print === print.value);
const free = computed(() => (data.value?.cameras ?? []).filter((c) => !form.value.cameras.some((x) => x.id === c.id)));
const exceptions = computed(() => Object.entries(data.value?.rules.cameras ?? {}).map(([id, days]) => ({ id, days, name: data.value.cameras.find((c) => c.id === id)?.name ?? id })));
const action = computed(() => (!form.value.on ? 'action.save' : !known.value ? 'deletion.look' : seen.value.files ? 'deletion.agree' : 'deletion.turnOn'));

function open() {
  const r = data.value.rules;
  form.value = { on: true, days: r.days, freePercent: r.freePercent, freeGb: r.freeGb, cameras: exceptions.value.map(({ id, days }) => ({ id, days })) };
  issues.value = []; seen.value = null;
  editing.value.open();
}
async function save() {
  issues.value = [];
  const p = print.value;
  try {
    if (form.value.on && !known.value) { seen.value = { ...await post('api/deletion/preview', { rules: rules.value }), print: p }; return false; }
    await post('api/deletion/save', { rules: rules.value, version: data.value.version, files: seen.value?.files });
  } catch (e) { issues.value = e.issues ?? []; seen.value = null; throw e; }
  say(form.value.on ? 'deletion.isOn' : 'deletion.isOff');
  await load();
  emit('changed');
  return true;
}
defineExpose({ load });
</script>

<template>
  <section v-if="data" class="card pad" aria-labelledby="deletion-title">
    <div class="row between">
      <h2 id="deletion-title">{{ t('deletion.title') }}</h2>
      <button v-if="data.mayChange" type="button" :disabled="data.broken" @click="open">{{ t(data.rules.on ? 'action.change' : 'deletion.setUp') }}</button>
    </div>
    <p v-if="data.broken" class="notice bad" role="alert">{{ t('error.file-broken') }}</p>
    <p v-else-if="data.byFile" class="notice bad" role="alert">{{ t('deletion.why.changed') }}</p>
    <p v-if="!data.rules.on">{{ t('deletion.off') }}</p>
    <template v-else>
      <p><PhraseText name="deletion.on" :values="{ days: number(data.rules.days) }" /></p>
      <ul v-if="exceptions.length" class="plain"><li v-for="x in exceptions" :key="x.id"><PhraseText name="deletion.exception" :values="{ camera: x.name, days: number(x.days) }" /></li></ul>
      <p><PhraseText name="deletion.onSpace" :values="{ percent: `${number(data.rules.freePercent)}%`, size: `${number(data.rules.freeGb)} GB` }" /></p>
    </template>

    <FormDialog ref="editing" wide :danger="form.on && known && seen.files > 0" :action="action" :title="t('deletion.title')" :save="save">
      <label class="check"><input v-model="form.on" type="checkbox">{{ t('deletion.enabled') }}</label>
      <template v-if="form.on">
        <div class="fields">
          <FieldLine name="days" texts="deletion" :issues="issues" :label="t('deletion.days')"><input v-model.number="form.days" type="number" min="1" max="3650" step="1" required dir="ltr"></FieldLine>
          <FieldLine name="freePercent" texts="deletion" :issues="issues" :label="t('deletion.freePercent')" :hint="t('deletion.freeHint')"><input v-model.number="form.freePercent" type="number" min="1" max="50" step="any" required dir="ltr"></FieldLine>
          <FieldLine name="freeGb" texts="deletion" :issues="issues" :label="t('deletion.freeGb')"><input v-model.number="form.freeGb" type="number" min="1" max="100000" step="any" required dir="ltr"></FieldLine>
        </div>
        <fieldset v-if="data.cameras.length">
          <legend>{{ t('deletion.exceptions') }}</legend>
          <div v-for="(x, i) in form.cameras" :key="i" class="row">
            <label>{{ t('camera.name') }}<select v-model="x.id" required><option v-for="c in data.cameras" v-show="c.id === x.id || free.includes(c)" :key="c.id" :value="c.id" :disabled="c.id !== x.id && !free.includes(c)">{{ c.name }}</option></select></label>
            <label>{{ t('deletion.daysShort') }}<input v-model.number="x.days" type="number" min="1" max="3650" step="1" required dir="ltr"></label>
            <button type="button" @click="form.cameras.splice(i, 1)">{{ t('deletion.removeException') }}</button>
          </div>
          <div class="row whole"><button type="button" :disabled="!free.length" @click="form.cameras.push({ id: free[0].id, days: form.days })">{{ t('deletion.addException') }}</button></div>
        </fieldset>
        <p class="soft">{{ t('deletion.about') }}</p>
        <div role="status">
          <template v-if="known">
            <p v-if="seen.files" class="notice bad"><strong><PhraseText name="deletion.preview" :values="{ files: number(seen.files), size: bytes(seen.bytes), until: when(seen.until) }" /></strong><span v-for="f in seen.folders.length > 1 ? seen.folders : []" :key="f.id" class="line"><bdi>{{ f.name }}</bdi>: {{ number(f.files) }} (<bdi dir="ltr">{{ bytes(f.bytes) }}</bdi>)</span></p>
            <p v-else class="notice good">{{ t('deletion.previewNone') }}</p>
            <p v-if="seen.away.length" class="notice"><PhraseText name="deletion.away" :values="{ folders: seen.away.join(', ') }" /></p>
          </template>
        </div>
      </template>
    </FormDialog>
  </section>
</template>
