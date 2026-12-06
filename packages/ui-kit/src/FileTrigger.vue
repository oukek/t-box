<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'

type PickerSource = 'photos' | 'camera' | 'files'

const props = defineProps<{
  select: (options: { accept?: string, multiple?: boolean, source?: 'photos' | 'files', sources?: PickerSource[] }, request: { signal: AbortSignal }) => Promise<File[]>
  accept?: string
  source?: 'photos' | 'files'
  sources?: PickerSource[]
  multiple?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ files: [File[]], error: [string] }>()
const busy = ref(false)
let pending: AbortController | undefined
async function click() {
  if (props.disabled || busy.value) {
    return
  }
  const controller = new AbortController()
  pending = controller
  busy.value = true
  try {
    const files = await props.select({ accept: props.accept, multiple: props.multiple, source: props.source, ...(props.sources && { sources: props.sources }) }, { signal: controller.signal })
    if (!controller.signal.aborted && files.length) {
      emit('files', files)
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      emit('error', error instanceof Error ? error.message : '无法读取所选文件')
    }
  } finally {
    busy.value = false
    pending = undefined
  }
}
onBeforeUnmount(() => pending?.abort())
defineExpose({ click })
</script>

<template>
  <button
    v-if="$slots.default"
    type="button"
    :disabled="disabled || busy"
    @click="click"
  ><slot /></button>
</template>
