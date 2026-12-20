<script setup lang="ts">
import type { Bounds } from '@t-box/whiteboard-contracts'
import type { Fragment } from './document'
import { computed } from 'vue'
import BlockShape from './BlockShape.vue'
import { visible } from './document'
import { expand, intersects, rotated, routed } from './geometry'

const props = defineProps<{
  doc: Fragment
  images?: Record<string, string>
  editing?: string
  selected?: string[]
  interactive?: boolean
  viewport?: Bounds
}>()
const scene = computed(() => visible(props.doc))
const blocks = computed(() =>
  scene.value.blocks.filter((b) => !props.viewport || intersects(rotated(b), expand(props.viewport, 120))),
)
const edges = computed(() => routed(scene.value))
const lifelines = computed(() => {
  const bottoms = new Map<string, number>()
  for (const { e, end } of edges.value) {
    if (e.sequence === undefined) {
      continue
    }
    for (const key of [e.from, e.to]) {
      bottoms.set(key, Math.max(bottoms.get(key) ?? -Infinity, end.y + 28))
    }
  }
  return scene.value.blocks
    .filter((b) => bottoms.has(b.id))
    .map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h, end: bottoms.get(b.id)! }))
})
</script>

<template>
  <g font-family="-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif">
    <BlockShape
      v-for="b in blocks.filter((b) => b.kind === 'frame')"
      :key="b.id"
      :b="b"
      :interactive="interactive"
      :editing="editing === b.id"
    />
    <path
      v-for="(l, i) in lifelines"
      :key="'life' + i"
      :d="'M' + l.x + ' ' + l.y + ' V' + l.end"
      stroke="#89a5ad"
      stroke-width="1.5"
      stroke-dasharray="6 5"
    />
    <g
      v-for="edge in edges"
      :key="edge.e.id"
      :data-edge="edge.e.id"
      stroke-linecap="round"
      stroke-linejoin="round"
      fill="none"
    >
      <path
        v-if="interactive"
        :d="edge.path"
        stroke="transparent"
        stroke-width="16"
        pointer-events="stroke"
      />
      <path
        v-if="selected?.includes(edge.e.id)"
        :d="edge.path"
        stroke="#2cbeac"
        stroke-width="9"
        opacity=".22"
      />
      <path
        :d="edge.path + ' ' + edge.head"
        :stroke="edge.e.color"
        :stroke-width="edge.e.tree ? 2.6 : 2"
      />
      <g
        v-if="edge.e.text && editing !== edge.e.id"
        :transform="'translate(' + edge.mid.x + ' ' + edge.mid.y + ')'"
      >
        <rect
          :x="-Math.min(100, edge.e.text.length * 7 + 9)"
          y="-12"
          :width="Math.min(200, edge.e.text.length * 14 + 18)"
          height="24"
          rx="7"
          fill="#ffffff"
          stroke="#d9e5e5"
        />
        <text
          text-anchor="middle"
          y="4.5"
          :fill="edge.e.color"
          font-size="13"
          font-weight="550"
        >{{
          edge.e.text.length > 13 ? edge.e.text.slice(0, 12) + '…' : edge.e.text
        }}</text>
      </g>
    </g>
    <BlockShape
      v-for="b in blocks.filter((b) => b.kind !== 'frame')"
      :key="b.id"
      :b="b"
      :src="b.asset ? images?.[b.asset] : undefined"
      :interactive="interactive"
      :editing="editing === b.id"
    />
  </g>
</template>
