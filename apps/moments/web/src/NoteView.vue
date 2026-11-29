<script setup lang="ts">
import type { Note } from '@t-box/moments-contracts'

import { displayDate } from './date'

defineProps<{ note: Note }>()
</script>

<template>
  <article class="note-view">
    <section
      v-for="(p, i) in [note.first, ...note.later]"
      :key="i"
      class="passage"
      :class="{ later: i }"
    >
      <small>{{ i ? '后来 · ' : '' }}<time :datetime="p.date" :title="p.date">{{ p.date.slice(0, 4) }}年{{ displayDate(p.date) }}</time></small>
      <p v-if="p.text">{{ p.text }}</p>
      <div v-if="p.photos.length" class="pictures">
        <img
          v-for="(src, j) in p.photos"
          :key="j"
          :src="src"
          loading="lazy"
          alt="片段照片"
        >
      </div>
    </section>
  </article>
</template>

<style scoped>
.passage {
  padding: 12px 0;
  overflow-wrap: anywhere;
}
.passage small {
  color: #596d78;
  font: 400 12px system-ui;
}
.passage p {
  white-space: pre-wrap;
  font-size: 15px;
  line-height: 1.85;
  margin: 6px 0;
  color: #283c49;
}
.later {
  margin: 8px 0 22px;
  padding-block: 0;
  border-left: 2px solid #acbec6;
  padding-left: 18px;
}
.pictures {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pictures img {
  max-width: min(100%, 360px);
  max-height: 280px;
  object-fit: contain;
  border-radius: 8px;
}
</style>
