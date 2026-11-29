<script setup lang="ts">
import type { Note } from '@t-box/moments-contracts'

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
      <small>{{ i ? '后来 · ' : '' }}{{ p.date }}</small>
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
  color: #566996;
  font: 600 12px system-ui;
}
.passage p {
  white-space: pre-wrap;
  line-height: 1.7;
  margin: 6px 0;
  color: #202b3c;
}
.later {
  margin-left: 10px;
  border-left: 2px solid #b8c5f1;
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
