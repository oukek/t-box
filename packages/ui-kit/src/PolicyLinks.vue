<script setup lang="ts">
import { ref } from 'vue'
import Modal from './Modal.vue'

interface Document { id: string, title: string, updatedAt: string, intro: string, sections: { title: string, paragraphs: string[] }[] }
defineProps<{ documents: Document[], notice?: boolean }>()
const selected = ref<Document | null>(null)
</script>

<template>
  <div class="policy-links">
    <span v-if="notice">登录前请阅读</span>
    <button
      v-for="document in documents"
      :key="document.id"
      type="button"
      @click="selected = document"
    >{{ document.title }}</button>
  </div>
  <Modal
    :open="!!selected"
    :title="selected?.title || '协议与隐私'"
    @close="selected = null"
  >
    <article
      v-if="selected"
      class="policy-body"
      tabindex="0"
      :aria-label="selected.title + '正文'"
    >
      <p class="policy-date">更新日期：{{ selected.updatedAt }}</p>
      <p>{{ selected.intro }}</p>
      <section v-for="section in selected.sections" :key="section.title">
        <h3>{{ section.title }}</h3>
        <p v-for="paragraph in section.paragraphs" :key="paragraph">{{ paragraph }}</p>
      </section>
    </article>
    <template #footer><button
      type="button"
      class="button button-primary"
      @click="selected = null"
    >关闭</button></template>
  </Modal>
</template>

<style scoped>
.policy-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 14px;
  margin: 16px 0;
  font-size: 13px;
  color: var(--muted, #64766d);
}
.policy-links button {
  border: 0;
  padding: 4px 0;
  color: var(--accent, #256a59);
  background: transparent;
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.policy-links button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 4px;
}
.policy-body {
  max-height: 55dvh;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 6px 0 0;
  font-size: 14px;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.policy-body h3 {
  font-size: 15px;
  margin: 22px 0 8px;
}
.policy-body p {
  margin: 8px 0;
}
.policy-date {
  color: var(--muted, #64766d);
}
</style>
