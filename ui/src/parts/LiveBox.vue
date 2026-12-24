<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ClockAlert, GripVertical } from '@lucide/vue';
import { LOOK_OF_CAMERA } from '../lib/looks.js';
import { clock } from '../lib/time.js';
import { number, t } from '../lib/store.js';
import PhraseText from './PhraseText.vue';
import StateMark from './StateMark.vue';

// One camera on the Live screen. The <video> stays where it is in the page, because moving it would stop the picture;
// the page puts the whole box into its place with CSS.
const props = defineProps({ camera: { type: Object, required: true }, picture: { type: Object, default: null }, lost: Boolean, sound: Boolean, editing: Boolean });
const emit = defineEmits(['video', 'gone', 'grab']);
const video = ref(null);
onMounted(() => { video.value.muted = true; emit('video', video.value); });
onBeforeUnmount(() => emit('gone'));
watch(() => props.sound, (on) => { video.value.muted = !on; });

const state = computed(() => props.picture?.state ?? 'opening');
const live = computed(() => state.value === 'live');
/** Only what is not in order gets a mark. */
const trouble = computed(() => (['degraded', 'unstable', 'paused'].includes(props.camera.state) && live.value ? props.camera.state : null));
const offline = computed(() => ['offline', 'paused'].includes(props.camera.state));
</script>

<template>
  <div class="film" :class="{ still: state === 'still' }"><video ref="video" playsinline muted disablepictureinpicture></video></div>
  <p class="cap"><GripVertical v-if="editing" class="grip" :size="16" aria-hidden="true" @pointerdown="emit('grab', $event)" /><bdi>{{ camera.name }}</bdi></p>
  <div v-if="state === 'still'" class="mid"><StateMark :look="offline ? LOOK_OF_CAMERA[camera.state] : 'unknown'" :text="t(offline ? `look.${camera.state}` : 'live.still')" /><span v-if="picture.at">{{ t('live.stoppedAt') }} <bdi dir="ltr" class="mono">{{ clock(picture.at) }}</bdi></span></div>
  <div v-else-if="!live" class="mid">
    <template v-if="offline"><StateMark :look="LOOK_OF_CAMERA[camera.state]" :text="t(`look.${camera.state}`)" /><span v-if="camera.last">{{ t('live.since') }} <bdi dir="ltr" class="mono">{{ clock(camera.last).slice(0, 5) }}</bdi></span></template>
    <span v-else>{{ t(lost ? 'live.lost' : { full: 'live.full', tired: 'live.tired', codec: 'live.codec' }[state] ?? 'live.opening') }}</span>
  </div>
  <StateMark v-if="trouble" class="mark" :look="LOOK_OF_CAMERA[trouble]" :text="t(`look.${trouble}`)" />
  <p v-if="live && picture.late" class="late" role="status"><ClockAlert :size="18" aria-hidden="true" />
    <span v-if="picture.late === 'unknown'">{{ t('live.lateUnknown') }}</span>
    <PhraseText v-else :name="picture.late < 90 ? 'live.lateSeconds' : 'live.lateMinutes'" :values="{ time: number(picture.late < 90 ? picture.late : Math.round(picture.late / 60)) }" /></p>
</template>
