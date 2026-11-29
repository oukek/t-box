<script setup lang="ts">
defineProps<{
  scene: 'note' | 'story' | 'search'
  title: string
  description: string
  action: string
}>()
defineEmits<{ activate: [] }>()
</script>

<template>
  <section class="empty-state">
    <span
      class="empty-art"
      :class="scene"
      aria-hidden="true"
    />
    <h2>{{ title }}</h2>
    <p>{{ description }}</p>
    <button class="primary" @click="$emit('activate')">{{ action }}</button>
  </section>
</template>
