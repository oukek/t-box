<script setup lang="ts">
import { useLauncherClock } from '@t-box/ui-kit/launcherClock'
import { computed } from 'vue'

defineProps<{ compact?: boolean }>()
const now = useLauncherClock(() => true)
const time = computed(() =>
  now.value.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }),
)
const seconds = computed(() => String(now.value.getSeconds()).padStart(2, '0'))
const fullTime = computed(() => `${time.value}:${seconds.value}`)
const date = computed(() =>
  now.value.toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }),
)
</script>

<template>
  <div :class="compact ? 'status-clock' : 'desktop-clock'">
    <p>{{ date }}</p>
    <time :datetime="now.toISOString()" :aria-label="fullTime"><span>{{ time }}</span><span class="desktop-clock-seconds" aria-hidden="true">:{{ seconds }}</span></time>
  </div>
</template>

<style scoped>
.status-clock {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding-inline: 5px;
  font-size: 13px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.status-clock p {
  margin: 0;
}
</style>
