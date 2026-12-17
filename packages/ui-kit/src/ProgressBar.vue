<template>
  <progress class="ark-progress" />
</template>

<style scoped>
.ark-progress {
  appearance: none;
  height: 6px;
  border: 0;
  border-radius: 100px;
  background: var(--progress-track, #e4edf1);
  color: var(--progress-fill, var(--accent, #387868));
  accent-color: currentColor;
  overflow: hidden;
}
.ark-progress::-webkit-progress-bar {
  border-radius: inherit;
  background: transparent;
}
.ark-progress::-webkit-progress-value {
  border-radius: inherit;
  background: currentColor;
}
.ark-progress::-moz-progress-bar {
  border-radius: inherit;
  background: currentColor;
}
.ark-progress:indeterminate {
  background: linear-gradient(90deg, transparent, currentColor, transparent) 0 0 / 45% 100% no-repeat
    var(--progress-track, #e4edf1);
  animation: progress-shift 1.25s ease-in-out infinite alternate;
}
@keyframes progress-shift {
  to {
    background-position: 100% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ark-progress:indeterminate {
    animation: none;
  }
}
</style>
