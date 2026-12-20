<script setup lang="ts">
import type { Board } from '@t-box/whiteboard-contracts'
import type { LocalLibrary } from '../storage/local'
import type { Card } from '../storage/workspace'
import { assetsOf } from '@t-box/whiteboard-contracts'
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Thumbnail from '../drawing/Thumbnail.vue'
import Glyph from './Glyph.vue'

const props = defineProps<{ local: LocalLibrary, card: Card }>()
const surface = ref<HTMLElement>()
const visible = ref(false)
const doc = shallowRef<Board>()
const images = shallowRef<Record<string, string>>({})
let observer: IntersectionObserver
onMounted(() => {
  observer = new IntersectionObserver(
    ([entry]) => {
      visible.value = entry.isIntersecting
    },
    { rootMargin: '160px' },
  )
  observer.observe(surface.value!)
})
onBeforeUnmount(() => observer?.disconnect())
watch([visible, () => props.card.local?.revision], async ([show, revision], _, onCleanup) => {
  let current = true
  onCleanup(() => {
    current = false
  })
  if (!show || !revision) {
    doc.value = undefined
    images.value = {}
    return
  }
  try {
    const board = await props.local.read(props.card.id, revision)
    if (!current) {
      return
    }
    doc.value = board
    const result: Record<string, string> = {}
    for (const key of assetsOf(board).slice(0, 10)) {
      if (!current) {
        return
      }
      const source = await props.local.asset(key)
      if (source) {
        result[key] = source
      }
    }
    if (current) {
      images.value = result
    }
  } catch {
    doc.value = undefined
  }
})
</script>

<template>
  <div ref="surface" class="cover">
    <Thumbnail
      v-if="doc"
      :doc="doc"
      :images="images"
      :background="doc.background"
      :padding="30"
    />
    <Glyph
      v-else
      :name="card.account ? 'cloud' : 'document'"
      :size="32"
    />
  </div>
</template>

<style scoped>
.cover {
  height: 138px;
  display: grid;
  place-items: center;
  overflow: hidden;
  background: #f1f6f5;
  color: #9bb5b3;
}
.cover svg:not(.glyph) {
  min-height: 0;
  max-height: 138px;
}
</style>
