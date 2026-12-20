<script setup lang="ts">
import type { SearchPanelNode } from '@t-box/app-contracts'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ node: Extract<SearchPanelNode, { kind: 'clock' }> }>()
const large = computed(() => props.node.style === 'title')
const now = ref(Date.now())
const date = computed(() => new Intl.DateTimeFormat('zh-CN', { timeZone: props.node.zone, month: 'long', day: 'numeric', weekday: 'long' }))
const time = computed(() => new Intl.DateTimeFormat('zh-CN', {
  timeZone: props.node.zone,
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: large.value ? '2-digit' : undefined,
}))
const display = computed(() => time.value.format(now.value))
const angles = computed(() => {
  const [hour = 0, minute = 0, second = 0] = display.value.split(':').map(Number)
  return [hour * 30 + minute / 2, minute * 6, second * 6]
})
let timer: ReturnType<typeof setTimeout>
function tick() {
  clearTimeout(timer)
  if (document.hidden) {
    return
  }
  const period = large.value ? 1000 : 60000
  now.value = Date.now()
  timer = setTimeout(tick, period - now.value % period)
}
watch(large, tick)
onMounted(() => {
  tick()
  document.addEventListener('visibilitychange', tick)
})
onUnmounted(() => {
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', tick)
})
</script>

<template>
  <div class="panel-clock" :class="{ large }">
    <div
      v-if="large"
      class="dial"
      aria-hidden="true"
    >
      <i
        v-for="(angle, index) in angles"
        :key="index"
        :style="{ transform: 'rotate(' + angle + 'deg)' }"
      />
    </div>
    <span>{{ node.text }}</span>
    <strong>{{ display }}</strong>
    <small>{{ date.format(now) }}</small>
  </div>
</template>

<style scoped>
.panel-clock {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 12px;
  padding: 9px 8px;
  font-weight: 500;
}
.panel-clock strong {
  grid-column: 2;
  grid-row: 1 / 3;
  font:
    550 22px / 1.2 system-ui,
    sans-serif;
  font-variant-numeric: tabular-nums;
}
.panel-clock small {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted, #536d68);
}
.panel-clock.large {
  grid-template-columns: auto minmax(0, 1fr);
  background: color-mix(in srgb, var(--accent, #22826e) 8%, transparent);
  padding: 16px;
  border-radius: 14px;
}
.large strong {
  grid-row: 2;
  color: var(--accent, #166556);
  font-size: clamp(26px, 6vw, 38px);
}
.dial {
  position: relative;
  width: clamp(48px, 13vw, 80px);
  aspect-ratio: 1;
  grid-row: 1 / 4;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
}
.dial::before {
  content: '';
  position: absolute;
  inset: 5%;
  border-radius: inherit;
  background: repeating-conic-gradient(from -1deg, currentColor 0deg 2deg, transparent 2deg 30deg);
  mask-image: radial-gradient(transparent 60%, black 61%);
  opacity: 0.5;
}
.dial i {
  position: absolute;
  bottom: 50%;
  left: calc(50% - 1px);
  width: 2px;
  height: 26%;
  border-radius: 2px;
  background: currentColor;
  transform-origin: bottom;
}
.dial i:nth-child(2) {
  height: 36%;
}
.dial i:last-child {
  height: 40%;
  background: var(--accent, #166556);
}
</style>
