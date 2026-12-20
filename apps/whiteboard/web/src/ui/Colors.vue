<script setup lang="ts">
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { isColor } from '@t-box/whiteboard-contracts'
import { ref, watch } from 'vue'
import Glyph from './Glyph.vue'

const props = defineProps<{ modelValue: string, choices: string[], label: string }>()
const emit = defineEmits<{ 'update:modelValue': [string] }>()
const custom = ref('')
watch(
  () => props.modelValue,
  (v) => {
    custom.value = v === 'none' ? '' : v
  },
  { immediate: true },
)
function customValue(raw: string) {
  custom.value = raw
  if (isColor(raw)) {
    emit('update:modelValue', raw)
  }
}
</script>

<template>
  <div class="field">
    <span>{{ label }}</span>
    <div class="colors">
      <button
        v-for="c in choices"
        :key="c"
        class="swatch"
        :class="{ clear: c === 'none' }"
        :style="{ backgroundColor: c === 'none' ? 'white' : c }"
        :aria-label="label + (c === 'none' ? '透明' : c)"
        :title="c === 'none' ? '透明' : c"
        :aria-pressed="modelValue === c"
        @click="emit('update:modelValue', c)"
      >
        <Glyph
          v-if="modelValue === c"
          name="check"
          :size="14"
        />
      </button>
      <FormControl
        :model-value="custom"
        :aria-label="label + '色值'"
        placeholder="#RRGGBB"
        maxlength="7"
        @update:model-value="customValue"
      />
    </div>
  </div>
</template>

<style scoped>
.colors {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.swatch {
  position: relative;
  display: grid;
  place-items: center;
  border: 1px solid #11243316;
  border-radius: 50%;
  width: 25px;
  height: 25px;
  box-sizing: border-box;
}
.swatch[aria-pressed='true'] {
  outline: 2px solid #0d8e82;
  outline-offset: 2px;
}
.clear {
  background: linear-gradient(45deg, transparent 46%, #c96368 46% 54%, transparent 54%);
}
.swatch .glyph {
  filter: drop-shadow(0 0 1.5px #fff);
  color: #112e35;
}
.colors .ark-control.ark-control {
  width: 90px;
  font-size: 12px;
  font-family: ui-monospace, monospace;
}
</style>
