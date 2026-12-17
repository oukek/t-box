<script setup lang="ts">
withDefaults(defineProps<{ name: string, size?: number }>(), { size: 20 })

const paths: Record<string, string> = {
  camera: 'M3 7h4l2-3h6l2 3h4v14H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  copy: 'M8 8h13v13H8z M16 8V3H3v13h5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v5l4 2',
  calculator:
    'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2 M8 7h8 M8 11h1 M12 11h1 M16 11h.1 M8 15h1 M12 15h1 M16 15v3 M8 18h1 M12 18h1',
  support:
    'M4 13v-2a8 8 0 0 1 16 0v2 M4 12H2v6h4v-6z M20 12h2v6h-4v-6z M20 18a4 4 0 0 1-4 4h-4 M10 22h4',
  wallet: 'M4 6h15v14H4z M4 6V4h13 M15 11h6v5h-6z M17 13.5h.01',
  join: 'M10 4h10v16H10 M3 12h11 M10 8l4 4-4 4',
  link: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2',
  share:
    'M16 5a3 3 0 1 1 6 0 3 3 0 0 1-6 0 M2 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0 M16 19a3 3 0 1 1 6 0 3 3 0 0 1-6 0 M8 10l8-4 M8 14l8 4',
  userPlus:
    'M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M3 21v-2a7 7 0 0 1 11-5 M19 13v8 M15 17h8',
  exchange: 'M4 7h16 M16 3l4 4-4 4 M20 17H4 M8 13l-4 4 4 4',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M12 11v5 M12 7h.01',
  lock: 'M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  settings:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z',
  task: 'M10 6h11 M10 12h11 M10 18h11 M3 6l1 1 2-2 M3 12l1 1 2-2 M3 18l1 1 2-2',
  history: 'M3 11a9 9 0 1 1 2.6 7 M3 4v7h7 M12 7v5l3 2',
  attach: 'm8 12 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9 M6 14l8-8',
  image:
    'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1 M3 17l6-6 4 4 3-3 5 5 M16 7h.01',
  folder: 'M3 6h6l2 2h10v12H3z',
  sidebar: 'M3 4h18v16H3z M9 4v16',
  file: 'M5 3h9l5 5v13H5z M14 3v5h5 M8 13h8 M8 17h5',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-2a8 8 0 0 1 16 0v2',
  logout: 'M10 4H4v16h6 M9 12h12 M17 8l4 4-4 4',
  home: 'm3 10 9-7 9 7 M5 9v12h14V9 M9 21v-7h6v7',
  apps: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  chat: 'M21 11a8 8 0 0 1-8 8H7l-4 3V11a9 9 0 1 1 18 0 M7 10h10 M7 14h6',
  send: 'M12 20V4 M5 11l7-7 7 7',
  stop: 'M6 6h12v12H6z',
  sparkle: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
  connection:
    'M3 8a14 14 0 0 1 18 0 M6 12a9 9 0 0 1 12 0 M9 16a4 4 0 0 1 6 0 M12 20h.01',
  ledger: 'M5 3h14v18H5z M9 3v18 M12 8h4 M12 12h4 M12 16h2',
  plus: 'M12 5v14 M5 12h14',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  arrowDown: 'M12 4v16 M6 14l6 6 6-6',
  arrowUp: 'M12 20V4 M6 10l6-6 6 6',
  search: 'M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15 M16 16l5 5',
  close: 'm6 6 12 12 M6 18 18 6',
  edit: 'm14 5 5 5 M4 20l5-1L21 7a2.1 2.1 0 0 0-4-4L5 15z',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  check: 'm5 12 4 4L19 6',
  calendar:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2 M7 3v4 M17 3v4 M3 11h18 M7 15h2 M13 15h2',
  food: 'M5 3v7a3 3 0 0 0 6 0V3 M8 3v18 M18 3c-3 3-4 7 0 8h1 M19 3v18',
  transport:
    'M5 16h14V6a3 3 0 0 0-3-3H8a3 3 0 0 0-3 3z M5 9h14 M8 16l-2 5 M16 16l2 5 M8 13h1 M15 13h1 M7 19h10',
  shopping: 'M5 7h14l2 14H3z M8 8V6a4 4 0 0 1 8 0v2',
  water: 'M12 2C10 6 5 11 5 15a7 7 0 0 0 14 0c0-4-5-9-7-13z M8 15a4 4 0 0 0 3 4',
  electricity: 'M14 2 4 14h7l-1 8 10-13h-7z',
  gas: 'M13 2c1 5-3 7-3 11-2-1-3-3-3-5-3 4-4 8-1 11a8 8 0 0 0 13-2c2-5-1-9-3-11 0 3-1 4-2 5 1-4 0-7-1-9z',
  fuel: 'M3 21h12 M5 21V4h9v17 M5 10h9 M14 12h1a2 2 0 0 1 2 2v3a2 2 0 0 0 4 0V9l-4-4 M18 6v4h3',
  charging: 'M8 3v5 M16 3v5 M5 8h14 M6 8v3a6 6 0 0 0 12 0V8 M12 17v2a3 3 0 0 1-3 3H7',
  housing: 'm3 10 9-7 9 7 M5 9v12h14V9 M9 21v-8h6v8',
  entertainment:
    'm9 3 12-1v14 M9 3v15 M9 7l12-1 M9 18a3 3 0 1 0-3 3 3 3 0 0 0 3-3 M21 16a3 3 0 1 0-3 3 3 3 0 0 0 3-3',
  health:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2 M9 5V3h6v2 M12 10v7 M8.5 13.5h7',
  salary:
    'M4 7h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1 M8 7V3h8v4 M3 12a22 22 0 0 0 18 0 M10 12v3h4v-3',
  bonus:
    'M3 8h18v5H3z M5 13v8h14v-8 M12 8v13 M12 8C3 8 4 1 8 3c3 1 4 5 4 5 M12 8c9 0 8-7 4-5-3 1-4 5-4 5',
  other: 'M5 5h4v4H5z M15 5h4v4h-4z M5 15h4v4H5z M15 15h4v4h-4z',
  expenseOut: 'M3 6h11v4 M3 6l2 14h14l1-5 M11 13l9-9 M15 4h5v5',
  incomeIn: 'M3 14v6h18v-6 M12 3v12 M7 10l5 5 5-5',
  grocery: 'M2 10h20l-3 10H5z M5 10l4-7 M12 10l5-7 M9 13l1 4 M15 13l-1 4',
  coffee: 'M3 8h13v5a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6z M16 9h2a3 3 0 0 1 0 6h-2 M2 21h17 M7 3v2 M12 2v3',
  rentKey: 'M11 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M10 11l9 9 3-3-2-2-2 2-2-2 2-2',
  property: 'M4 21V5h10v16 M14 10h6v11 M2 21h20 M7 8h1 M10 8h1 M7 12h1 M10 12h1 M8 21v-5h3v5 M17 13h.1 M17 16h.1',
  repair: 'M14 4a5 5 0 0 0-6 6L3 16a2.5 2.5 0 0 0 4 4l6-7a5 5 0 0 0 6-6l-3 3-3-3z',
  parking: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 17V7h4a3 3 0 0 1 0 6H9',
  carCare: 'M3 13l2-6h12l2 6 M3 13h16v6H3z M5 19v2 M17 19v2 M6 16h2 M14 16h2 M18 3l2 2 2-2',
  dumbbell: 'M2 10v4 M5 7h3v10H5z M8 12h8 M16 7h3v10h-3z M22 10v4',
  shield: 'M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5z M8.5 11.5l2.5 2.5 4.5-5',
  shirt: 'M8 3l-6 4 3 5 3-2v11h8V10l3 2 3-5-6-4a4 4 0 0 1-8 0z',
  scissors: 'M8 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M8 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M7.5 8l13 12 M7.5 15l13-12',
  paw: 'M8 14c2-5 6-5 8 0 1 2 4 3 3 5-1 3-5 0-7 0s-6 3-7 0c-1-2 2-4 3-5z M6 10a2 2.5 0 1 1-4 0 2 2.5 0 1 1 4 0z M10 6a2 2.5 0 1 1-4 0 2 2.5 0 1 1 4 0z M18 6a2 2.5 0 1 1-4 0 2 2.5 0 1 1 4 0z M22 10a2 2.5 0 1 1-4 0 2 2.5 0 1 1 4 0z',
  bottle: 'M9 6V4a3 3 0 0 1 6 0v2 M7 6h10v3H7z M8 9l-1 4v6a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-6l-1-4 M7 14h4 M7 17h3',
  board: 'M3 4h18v12H3z M12 16v3 M7 22l5-3 5 3 M7 11l3-3 3 2 4-4',
  book: 'M2 5c4-1 7-1 10 2 3-3 6-3 10-2v14c-4-1-7-1-10 2-3-3-6-3-10-2z M12 7v14',
  suitcase: 'M8 6V4h8v2 M4 7h16v13H4z M8 7v13 M16 7v13 M7 20v2 M17 20v2',
  giftEnvelope: 'M2 6h20v13H2z M2 6l8 6 M22 6l-8 6 M12 16l-3-3c-2-3 1-5 3-2 2-3 5-1 3 2z',
  apron: 'M8 3h8l1 5 4 3-2 10H5L3 11l4-3z M9 3a3 4 0 0 0 6 0 M8 13h8v2a4 3 0 0 1-8 0z',
  overtime: 'M18 10a8 8 0 1 0-8 10 M10 6v5l3 2 M18 13v8 M14 17h8',
  percent: 'M5 20L19 4 M9 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M21 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  shop: 'M3 9l2-6h14l2 6 M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0 M5 12v9h14v-9 M9 21v-6h5v6',
  nib: 'M4 20l3-10 9-7 5 5-8 9z M4 20l7-7 M15 4l5 5 M11 12h.1',
  lecture: 'M4 3h17v12h-8 M15 7h3 M15 10h2 M9 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M2 21v-4a3 3 0 0 1 3-3h4l4-4 M9 17v4',
  bank: 'M2 8l10-6 10 6H2z M5 11v7 M10 11v7 M15 11v7 M20 11v7 M2 21h20',
  pie: 'M11 3a9 9 0 1 0 10 10H11z M14 2v8h8a9 9 0 0 0-8-8z',
  rentIncome: 'M2 11l8-8 8 8 M4 10v10h6 M8 10h4 M13 15c0-3 9-3 9 0s-9 3-9 0z M13 15v4c0 3 9 3 9 0v-4',
  tag: 'M3 3h9l10 10-9 9L3 12z M7 7h.1',
  copyright: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z M15 9a4 4 0 1 0 0 6',
  redPacket: 'M5 3h14v18H5z M5 6q7 7 14 0 M14 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  cap: 'M2 9l10-5 10 5-10 5z M6 11v5q6 5 12 0v-5 M22 9v7',
  trophy: 'M7 3h10v6a5 5 0 0 1-10 0z M7 5H3v2a5 5 0 0 0 5 5 M17 5h4v2a5 5 0 0 1-5 5 M12 14v5 M7 21h10 M10 19h4',
  family: 'M11 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M20 9a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z M2 20v-2a6 6 0 0 1 12 0v2 M15 14a5 5 0 0 1 7 5v1',
  homePlus: 'M2 11l9-8 9 8 M5 10v10h7 M8 20v-6h4 M18 14v8 M14 18h8',
  ticket: 'M2 7h20v3a2 2 0 0 0 0 4v3H2v-3a2 2 0 0 0 0-4z M15 8v1 M15 11v2 M15 15v1',
  bowl: 'M2 12h20a10 8 0 0 1-20 0z M8 21h8 M7 9l6-6 M12 9l8-6',
  umbrella: 'M2 13a10 10 0 0 1 20 0q-3-3-5 0-3-3-5 0-3-3-5 0-2-3-5 0z M12 3V2 M12 13v6a2 2 0 0 0 4 0',
  pension: 'M3 14h3l4 2h4a2 2 0 0 1 0 4h-4 M3 19l6 3h6l7-6c0-2-2-3-4-1l-2 2 M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  warning: 'M12 3 2 21h20z M12 9v5 M12 17v.1',
  refresh: 'M20 7a9 9 0 0 0-16 2 M20 3v5h-5 M4 17a9 9 0 0 0 16-2 M4 21v-5h5',
}
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name] || paths.other" />
  </svg>
</template>
