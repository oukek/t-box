<template>
  <details class="ark-disclosure">
    <summary><slot name="summary" /></summary>
    <slot />
  </details>
</template>

<style scoped>
.ark-disclosure > summary {
  list-style: none;
  cursor: pointer;
}
.ark-disclosure > summary::-webkit-details-marker {
  display: none;
}
.ark-disclosure > summary:not(:has(svg))::before {
  content: '';
  display: inline-block;
  width: 0.4em;
  height: 0.4em;
  margin-inline-end: 0.65em;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: translateY(-0.08em) rotate(-45deg);
}
.ark-disclosure[open] > summary::before {
  transform: translateY(-0.2em) rotate(45deg);
}
</style>
