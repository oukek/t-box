<script setup lang="ts">
import type { Fragment } from './document'
import { computed } from 'vue'
import { visible } from './document'
import { expand, fullBounds } from './geometry'
import Graph from './Graph.vue'

const props = defineProps<{
  doc: Fragment
  images?: Record<string, string>
  background?: string
  padding?: number
}>()
const viewBox = computed(() => {
  const box = expand(fullBounds(visible(props.doc)), props.padding ?? 28)
  return [box.x, box.y, box.w, box.h].join(' ')
})
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :viewBox="viewBox"
    :style="{ background: background || 'transparent' }"
    width="100%"
    height="100%"
    aria-hidden="true"
  >
    <Graph :doc="doc" :images="images" />
  </svg>
</template>
