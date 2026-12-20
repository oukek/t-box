<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { ref } from 'vue'

const props = defineProps<{ value: string, title: string, max?: number }>()
const emit = defineEmits<{ close: [], submit: [string] }>()
const name = ref(props.value)
function submit() {
  if (name.value.trim()) {
    emit('submit', name.value.trim())
  }
}
function enter(event: KeyboardEvent) {
  if (!event.isComposing && event.keyCode !== 229) {
    submit()
  }
}
</script>

<template>
  <Modal
    :open="true"
    :title="title"
    @close="emit('close')"
  >
    <FormControl
      v-model="name"
      class="title-field"
      :aria-label="title"
      :maxlength="max ?? 80"
      @keydown.enter.prevent="enter"
      @focus="($event.target as HTMLInputElement).select()"
    />
    <template #footer><button class="btn" @click="emit('close')">取消</button><button
      :disabled="!name.trim()"
      class="btn primary"
      @click="submit"
    >确定</button></template>
  </Modal>
</template>

<style scoped>
.title-field {
  width: 100%;
}
</style>
