<script lang="ts">
const paths: Record<string, string> = {
  select: 'M5 3l14 10-7 1.2L8 21z',
  hand: 'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7c-3 0-5-2-6-4l-3-5q0-3 3-1l1 1',
  pen: 'M4 20l1-5L16 4q2-2 4 0t0 4L9 19zM14 6l4 4M5 15l4 4',
  marker: 'M3 21h8m-6-4 2-4 5 4-4 2zM6 12l9-10 7 6-9 10z',
  erase: 'M3.5 13.5l10-10q1.5-1.5 3 0l4 4q1.5 1.5 0 3L11 20H8l-4.5-4.5q-1-1 0-2zM7 10l7 7M10 20h11',
  rect: 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z',
  ellipse: 'M21 12a9 8 0 1 1-18 0 9 8 0 1 1 18 0',
  diamond: 'M12 2l10 10-10 10L2 12z',
  triangle: 'M12 3l10 17H2z',
  database: 'M4 6a8 3 0 0 0 16 0 8 3 0 0 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0',
  pill: 'M8 6h8a6 6 0 0 1 0 12H8A6 6 0 0 1 8 6z',
  line: 'M4 20L20 4',
  arrow: 'M4 20L20 4M8 4h12v12',
  connect: 'M3 4h6v5H3zM15 15h6v5h-6zM6 9v2q0 2 2 2h8q2 0 2 2',
  text: 'M4 8V4h16v4m-8-4v16m-4 0h8',
  note: 'M4 4h16v10l-6 6H4zM14 20v-6h6M8 9h7',
  image:
    'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 16l6-6 5 5 3-3 4 4M15 8h.1',
  frame: 'M6 3v18M18 3v18M3 6h18M3 18h18',
  undo: 'M9 5l-6 6 6 6M3 11h12q6 0 6 7',
  redo: 'M15 5l6 6-6 6M21 11H9q-6 0-6 7',
  plus: 'M12 4v16M4 12h16',
  minus: 'M4 12h16',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12l5 5L20 6',
  back: 'M14 5l-7 7 7 7',
  down: 'M6 9l6 6 6-6',
  right: 'M9 5l7 7-7 7',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  importFile: 'M12 4v12M7 11l5 5 5-5M4 16v4h16v-4',
  export: 'M12 16V3M7 8l5-5 5 5M4 13v7h16v-7',
  copy: 'M9 8h10a2 2 0 0 1 2 2v10H9zM6 16H3V4h11v1',
  trash: 'M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3M10 10v7M14 10v7',
  star: 'M12 3l3 6 6.5 1-4.7 4.6L18 21l-6-3.2L6 21l1.2-6.4L2.5 10 9 9z',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0m-2 5 6 6',
  history: 'M4 10a8.5 8.5 0 1 1 1 7M4 4v6h5M12 7v5l3 2',
  cloud: 'M6 18a4 4 0 0 1-.5-8A6.5 6.5 0 0 1 18 9a4.5 4.5 0 0 1 0 9z',
  document: 'M6 3h8l5 5v13H6zM14 3v6h5M9 12h7M9 16h5',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  library: 'M4 4h4v16H4zM11 4v16M14 5l4-1 3 15-4 1z',
  shapes: 'M3 4h10v10H3zM21 15a6 6 0 1 1-12 0 6 6 0 1 1 12 0',
  sliders: 'M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m6 4v6',
  fit: 'M3 9V4h6M15 4h6v5M3 15v5h6M15 20h6v-5',
  sparkle: 'M10 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v6m-3-3h6',
  bold: 'M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z',
  lock: 'M5 10h14v10H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v2',
  unlock: 'M5 10h14v10H5zM8 10V7a4 4 0 1 1 8 0m-4 7v2',
  paint: 'M4 4h13v6H4zM17 7h3v6h-9v3m-1 0h2v5h-2z',
  arrange: 'M3 4h7v5H3zM14 4h7v5h-7zM8 15h8v5H8zM6 9v3h12V9m-6 3v3',
  fullscreen: 'M4 10V4h6M4 4l6 6m4 10h6v-6m0 6-6-6',
}
</script>

<script setup lang="ts">
defineProps<{ name: string, size?: number, solid?: boolean }>()
</script>

<template>
  <svg
    class="glyph"
    :width="size ?? 19"
    :height="size ?? 19"
    viewBox="0 0 24 24"
    aria-hidden="true"
    :fill="solid ? 'currentColor' : 'none'"
    stroke="currentColor"
    :stroke-width="name === 'more' ? 3.7 : 1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
.glyph {
  flex: none;
  vertical-align: middle;
  display: block;
}
</style>
