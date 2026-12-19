<script setup>
import { onMounted, ref } from 'vue';
import { linkTo, logoVersion, t } from '../lib/store.js';

// The complete list comes with the package. The development start has none.
const list = `${linkTo('')}licences.txt`;
const there = ref(false);
onMounted(async () => { try { there.value = (await fetch(list, { method: 'HEAD' })).ok; } catch { /* then without the link */ } });
</script>

<template>
  <h1>{{ t('page.about') }}</h1>
  <section class="card pad">
    <img :src="`${linkTo('')}logo?v=${logoVersion}`" alt="" width="72" height="72">
    <p>{{ t('about.archivon') }}</p>
    <p><strong>{{ t('about.risk') }}</strong></p>
    <h2>FFmpeg</h2>
    <p>{{ t('about.ffmpeg') }} <a href="https://ffmpeg.org" target="_blank" rel="noopener noreferrer" dir="ltr">ffmpeg.org</a></p>
    <h2>MongoDB</h2>
    <p>{{ t('about.mongodb') }} <a href="https://www.mongodb.com/legal/licensing/server-side-public-license" target="_blank" rel="noopener noreferrer" dir="ltr">SSPL</a></p>
    <p v-if="there"><a :href="list" target="_blank">{{ t('about.all') }}</a></p>
  </section>
</template>
