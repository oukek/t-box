<script setup lang="ts">
import type { TemplateId } from '../diagram/templates'
import { makeTemplate, templateIds, templateName } from '../diagram/templates'
import Thumbnail from '../drawing/Thumbnail.vue'

const emit = defineEmits<{ select: [TemplateId] }>()
const templates = templateIds.map((id) => ({ id, title: templateName(id), doc: makeTemplate(id) }))
</script>

<template>
  <div class="template-list">
    <button
      v-for="t in templates"
      :key="t.id"
      @click="emit('select', t.id)"
    >
      <span><Thumbnail :doc="t.doc" :padding="28" /></span>{{ t.title }}
    </button>
  </div>
</template>

<style scoped>
.template-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(130px, 45%), 1fr));
  gap: 10px;
  padding: 2px;
}
.template-list button {
  display: grid;
  gap: 8px;
  text-align: left;
  font-size: 13px;
  font-weight: 550;
  padding-bottom: 10px;
}
.template-list span {
  height: 96px;
  border-radius: 12px;
  border: 1px solid var(--line);
  background: #f9fbfb;
  display: block;
  padding: 6px;
}
.template-list button:hover span {
  border-color: var(--accent);
  background: #f0fbf8;
}
</style>
