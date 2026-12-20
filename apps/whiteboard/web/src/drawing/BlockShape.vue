<script setup lang="ts">
import type { Block } from '@t-box/whiteboard-contracts'
import { computed } from 'vue'
import { head, readable, wrap } from './geometry'

const props = defineProps<{ b: Block, src?: string, editing?: boolean, interactive?: boolean }>()
const w = computed(() => props.b.w)
const h = computed(() => props.b.h)
const fontColor = computed(() =>
  props.b.kind === 'text' ? props.b.color : props.b.fill === 'none' ? props.b.color : readable(props.b.fill),
)
const anchor = computed(() =>
  props.b.align === 'left' ? 'start' : props.b.align === 'right' ? 'end' : 'middle',
)
const lines = computed(() => {
  const { b } = props
  if (!b.text || props.editing) {
    return []
  }
  const width = b.lane === 'row' ? 76 : b.kind === 'diamond' ? b.w * 0.61 : b.w - (b.kind === 'text' ? 4 : 22)
  const height =
    b.h * (b.kind === 'diamond' ? 0.64 : b.kind === 'triangle' ? 0.55 : 1) - (b.kind === 'database' ? 22 : 0)
  const rows = wrap(b.text, width, b.size)
  const limit = Math.max(1, Math.floor(height / (b.size * 1.28)))
  const result = rows.slice(0, limit)
  if (rows.length > limit) {
    result[limit - 1] = result[limit - 1].slice(0, -1) + '…'
  }
  return result
})
const arrow = computed(() => {
  const points = props.b.points
  if (props.b.kind !== 'arrow' || !points) {
    return ''
  }
  const i = points.length
  return head(
    { x: points[i - 2], y: points[i - 1] },
    { x: points[i - 4], y: points[i - 3] },
    Math.max(11, props.b.weight * 3.5),
  )
})
const ink = computed(() => {
  const p = props.b.points
  if (!p) {
    return ''
  }
  let s = 'M' + p[0] + ' ' + p[1]
  for (let i = 2; i < p.length - 2; i += 2) {
    s += ' Q' + p[i] + ' ' + p[i + 1] + ' ' + (p[i] + p[i + 2]) / 2 + ' ' + (p[i + 1] + p[i + 3]) / 2
  }
  return s + ' L' + p[p.length - 2] + ' ' + p[p.length - 1]
})
const centerY = computed(() =>
  props.b.kind === 'frame' && props.b.lane !== 'row'
    ? 23
    : props.b.kind === 'triangle'
      ? h.value * 0.66
      : props.b.kind === 'database'
        ? h.value / 2 + 5
        : h.value / 2,
)
</script>

<template>
  <g
    :data-block="b.id"
    :transform="
      'translate(' + b.x + ' ' + b.y + ') rotate(' + (b.rotation || 0) + ' ' + w / 2 + ' ' + h / 2 + ')'
    "
    :opacity="b.opacity ?? (b.kind === 'marker' ? 0.38 : 1)"
  >
    <g
      :stroke="b.color"
      :stroke-width="b.weight"
      :stroke-dasharray="b.dash ? '8 6' : undefined"
      stroke-linecap="round"
      stroke-linejoin="round"
      :fill="b.fill"
    >
      <template v-if="b.points">
        <path
          v-if="interactive"
          :d="ink"
          fill="none"
          stroke="transparent"
          :stroke-width="Math.max(b.weight + 8, 15)"
          pointer-events="stroke"
        />
        <path :d="ink" fill="none" />
        <path
          v-if="arrow"
          :d="arrow"
          fill="none"
          stroke-dasharray="none"
        />
      </template>
      <template v-else-if="b.kind === 'image'">
        <image
          v-if="src"
          :href="src"
          :width="w"
          :height="h"
          preserveAspectRatio="none"
        />
        <rect
          v-else
          :width="w"
          :height="h"
          fill="#e6eff1"
          stroke-dasharray="4 4"
        />
      </template>
      <ellipse
        v-else-if="b.kind === 'ellipse'"
        :cx="w / 2"
        :cy="h / 2"
        :rx="w / 2"
        :ry="h / 2"
        pointer-events="all"
      />
      <polygon
        v-else-if="b.kind === 'diamond'"
        :points="[w / 2, 0, w, h / 2, w / 2, h, 0, h / 2].join(' ')"
        pointer-events="all"
      />
      <polygon
        v-else-if="b.kind === 'triangle'"
        :points="[w / 2, 0, w, h, 0, h].join(' ')"
        pointer-events="all"
      />
      <g v-else-if="b.kind === 'database'" pointer-events="all">
        <path :d="'M0 10 V' + (h - 10) + ' A' + w / 2 + ' 10 0 0 0 ' + w + ' ' + (h - 10) + ' V10Z'" />
        <ellipse
          :cx="w / 2"
          cy="10"
          :rx="w / 2"
          ry="10"
        />
      </g>
      <g v-else-if="b.kind === 'frame'">
        <rect
          :width="w"
          :height="h"
          rx="12"
          :pointer-events="interactive ? 'stroke' : undefined"
        />
        <path :d="b.lane === 'row' ? 'M86 0 V' + h : 'M0 42 H' + w" opacity=".26" />
        <rect
          :width="b.lane === 'row' ? Math.min(86, w) : w"
          :height="b.lane === 'row' ? h : Math.min(42, h)"
          :fill="b.lane ? b.color : 'transparent'"
          rx="10"
          fill-opacity=".08"
          stroke="none"
        />
      </g>
      <g
        v-else-if="b.kind === 'note'"
        stroke="none"
        pointer-events="all"
      >
        <rect
          x="1"
          y="4"
          :width="w"
          :height="h"
          rx="4"
          fill="#173f4c"
          opacity=".08"
        />
        <path :d="'M0 0 H' + w + ' V' + (h - 16) + ' L' + (w - 16) + ' ' + h + ' H0Z'" />
        <path
          :d="'M' + (w - 16) + ' ' + h + ' v-16 h16Z'"
          fill="#573d21"
          opacity=".18"
        />
      </g>
      <rect
        v-else
        :width="w"
        :height="h"
        :rx="b.kind === 'pill' ? h / 2 : (b.radius ?? 9)"
        :stroke="b.kind === 'text' ? 'none' : b.color"
        pointer-events="all"
      />
    </g>
    <text
      v-if="lines.length"
      :fill="fontColor"
      :font-size="b.size"
      :font-weight="b.bold ? 650 : 500"
      :text-anchor="anchor"
      pointer-events="none"
    >
      <tspan
        v-for="(line, i) in lines"
        :key="i"
        :x="
          b.lane === 'row'
            ? 43
            : anchor === 'start'
              ? b.kind === 'text'
                ? 2
                : 12
              : anchor === 'end'
                ? w - 12
                : w / 2
        "
        :y="centerY + (i - (lines.length - 1) / 2) * b.size * 1.3 + b.size * 0.35"
      >{{ line }}</tspan>
    </text>
  </g>
</template>
