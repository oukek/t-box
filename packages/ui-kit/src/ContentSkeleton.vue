<script setup lang="ts">
defineProps<{ label: string }>()
</script>

<template>
  <div
    class="content-skeleton"
    role="status"
    :aria-label="label"
  >
    <div
      v-for="row in 3"
      :key="row"
      class="placeholder-row"
      aria-hidden="true"
    >
      <i /><span /><small />
    </div>
  </div>
</template>

<style scoped>
.content-skeleton {
  display: grid;
  gap: 16px;
  padding: 18px;
  max-width: 720px;
  border-radius: 12px;
  background: var(--surface, #fafbfc);
}
.placeholder-row {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 6px 12px;
  align-items: center;
}
.placeholder-row > * {
  border-radius: 4px;
  background: #e6eaee;
}
.placeholder-row i {
  grid-row: span 2;
  height: 30px;
  border-radius: 9px;
}
.placeholder-row span {
  width: 52%;
  height: 9px;
}
.placeholder-row small {
  width: 72%;
  height: 6px;
  opacity: 0.7;
}
.placeholder-row:nth-child(2) span {
  width: 66%;
}
@media (prefers-reduced-motion: no-preference) {
  .placeholder-row {
    animation: pulse 1.8s ease-in-out infinite alternate;
  }
  @keyframes pulse {
    to {
      opacity: 0.55;
    }
  }
}
</style>
