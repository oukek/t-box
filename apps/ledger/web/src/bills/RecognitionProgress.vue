<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<template>
  <div
    class="recognition-progress"
    role="status"
    aria-live="polite"
  >
    <div class="progress-body">
      <span class="spinner" aria-hidden="true" />
      <strong>{{ title }}</strong>
    </div>
  </div>
</template>

<style scoped>
.recognition-progress {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  background: #ffffffcc;
  backdrop-filter: blur(2px);
}
.progress-body {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 20px;
  border-radius: 12px;
  background: white;
  box-shadow: 0 4px 24px #2034471a;
  font-size: 15px;
  color: var(--ink);
}
.spinner {
  flex: none;
  width: 20px;
  height: 20px;
  border: 3px solid #18836d30;
  border-top-color: #18836d;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinner {
    animation: none;
  }
}
</style>
