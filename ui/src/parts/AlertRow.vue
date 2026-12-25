<script setup>
import { computed } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { go, linkTo, may, number, t, when } from '../lib/store.js';
import StateMark from './StateMark.vue';

// One alert. With `check` it has a box to check it off.
const props = defineProps({ alert: { type: Object, required: true }, check: Boolean, busy: Boolean });
defineEmits(['check']);
const FEW = 5;
const PERMISSION = { diagnostics: 'system.diagnostics', storage: 'storage.view' };
const known = (...keys) => { const k = keys.find((x) => t(x) !== x); return k ? t(k) : null; };

const look = computed(() => (props.alert.endedAt !== null ? 'unknown' : props.alert.level === 'urgent' ? 'offline' : 'degraded'));
const title = computed(() => t(`alert.${props.alert.rule}`));
/** What exactly is wrong, as far as there is more to say than the title. */
function explain(rule, detail) {
  if (detail === null) return null;
  if (rule === 'camera-missing') return t('alert.minutesMissing', { minutes: detail });
  if (rule === 'files-waiting' || rule === 'damaged-files') return t('alert.files', { files: number(Number(detail)) });
  if (rule === 'certificate') return /^\d+$/.test(detail) ? t('alert.daysLeft', { days: number(Number(detail)) }) : known(`https.${detail}`);
  if (rule === 'deletion-stopped') return known(`deletion.why.${detail}`);
  if (rule === 'backup') return t('backup.failed');
  return known(`cause.${detail}`, `folder.${detail}`, `warning.${detail}`, `problem.${detail}`, `part.${detail}`);
}
const cameras = computed(() => props.alert.cameras ?? []);
/** Those that are still in trouble come first. */
const sorted = computed(() => cameras.value.toSorted((a, b) => (a.endedAt !== null) - (b.endedAt !== null) || a.name.localeCompare(b.name)));
const page = computed(() => (props.alert.cameras ? null : props.alert.rule.startsWith('folder-') || ['many-missing', 'files-waiting', 'deletion-stopped'].includes(props.alert.rule) ? 'storage' : 'diagnostics'));
const lasted = computed(() => {
  const minutes = Math.max(1, Math.round(((props.alert.endedAt ?? Date.now()) - props.alert.since) / 60_000));
  return minutes < 100 ? `${number(minutes)} ${t('unit.minutes')}` : minutes < 48 * 60 ? `${number(minutes / 60, 1)} ${t('unit.hours')}` : `${number(minutes / 1440, 1)} ${t('unit.days')}`;
});
</script>

<template>
  <li class="alert">
    <label v-if="check" class="check seen"><input type="checkbox" :checked="alert.checked" :disabled="busy" @change="$emit('check', $event.target.checked)"><span>{{ t('alert.check') }}<span class="unseen">: {{ title }} <bdi>{{ alert.name ?? cameras.map((c) => c.name).join(', ') }}</bdi></span></span></label>
    <div class="what">
      <StateMark :look="look" :text="title" />
      <p v-if="alert.name"><bdi>{{ alert.name }}</bdi></p>
      <p v-if="!alert.cameras && explain(alert.rule, alert.detail)" class="soft">{{ explain(alert.rule, alert.detail) }}</p>
      <template v-if="alert.cameras">
        <p v-if="cameras.length > FEW" class="soft">{{ t('alert.cameras', { count: number(cameras.length), open: number(cameras.filter((c) => c.endedAt === null).length) }) }}</p>
        <component :is="cameras.length > FEW ? 'details' : 'div'">
          <summary v-if="cameras.length > FEW"><ChevronDown :size="18" aria-hidden="true" />{{ t('alert.which') }}</summary>
          <ul>
            <li v-for="c in sorted" :key="c.id"><a v-if="may('health.view')" :href="linkTo('camera', { id: c.id })" @click.exact.prevent="go('camera', { id: c.id })"><bdi>{{ c.name }}</bdi></a><bdi v-else>{{ c.name }}</bdi><span v-if="explain(alert.rule, c.detail)" class="soft"> · {{ explain(alert.rule, c.detail) }}</span><span v-if="c.endedAt !== null && alert.endedAt === null" class="soft"> · {{ t('alert.fine') }}</span></li>
          </ul>
        </component>
      </template>
    </div>
    <div class="times soft">
      <p>{{ t('alert.since') }} <bdi dir="ltr" class="mono">{{ when(alert.since) }}</bdi></p>
      <p v-if="alert.endedAt !== null">{{ t('alert.ended') }} <bdi dir="ltr" class="mono">{{ when(alert.endedAt) }}</bdi> ({{ lasted }})</p>
      <p v-else><strong>{{ t('alert.open') }}</strong> ({{ lasted }})</p>
      <p v-if="alert.times > 1">{{ t('alert.times', { times: number(alert.times) }) }}</p>
      <p v-if="alert.checked">{{ t('alert.checkedBy') }} <bdi>{{ alert.checkedBy }}</bdi>, <bdi dir="ltr" class="mono">{{ when(alert.checkedAt) }}</bdi></p>
      <a v-if="page && may(PERMISSION[page])" :href="linkTo(page)" @click.exact.prevent="go(page)">{{ t('action.show') }}<span class="unseen">: {{ title }}</span></a>
    </div>
  </li>
</template>
