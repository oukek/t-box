<script setup lang="ts">
import type { Paper } from '@t-box/whiteboard-contracts'
import { computed, useId } from 'vue'
import { readable } from './geometry'

const p = defineProps<{ paper: Paper, background: string, scale: number, x: number, y: number }>()
const color = computed(() => readable(p.background))
const step = computed(() => {
  let n = p.scale * 22
  while (n < 12) {
    n *= 2
  }
  return n
})
const id = 'grid' + useId().replaceAll('-', '')
</script>

<template>
  <rect
    width="100%"
    height="100%"
    :fill="background"
  />
  <template v-if="paper !== 'plain'">
    <defs>
      <pattern
        :id="id"
        patternUnits="userSpaceOnUse"
        :width="step"
        :height="step"
        :x="x % step"
        :y="y % step"
      >
        <circle
          v-if="paper === 'dots'"
          cx="2"
          cy="2"
          r="1"
          :fill="color"
          opacity=".18"
        />
        <path
          v-else
          :d="'M0 .5 H' + step + (paper === 'grid' ? ' M.5 0 V' + step : '')"
          fill="none"
          :stroke="color"
          stroke-opacity=".1"
        />
      </pattern>
    </defs>
    <rect
      width="100%"
      height="100%"
      :fill="'url(#' + id + ')'"
    />
  </template>
</template>
