<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import BottomSheet from './dialog/components/BottomSheet.vue'

type PickerSource = 'photos' | 'camera' | 'files'
interface Selection { accept?: string, multiple?: boolean, source?: 'photos' | 'files', sources?: PickerSource[] }
interface Picker {
  (options: Selection, request: { signal: AbortSignal }): Promise<File[]>
  pickerSources?(options: Selection): PickerSource[] | Promise<PickerSource[]>
}
defineOptions({ inheritAttrs: false })
const props = defineProps<{
  select: Picker
  availableSources?: () => Promise<PickerSource[]>
  beforeSelect?: () => Promise<boolean>
  accept?: string
  source?: 'photos' | 'files'
  sources?: PickerSource[]
  multiple?: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{ files: [File[]], error: [string] }>()

const busy = ref(false)
const choosing = ref(false)
const supported = ref<PickerSource[]>()
const menuSources = computed(() => supported.value ?? [...new Set(props.sources || [])])
const sourceLabels: Record<PickerSource, { title: string, detail: string, icon: string }> = {
  camera: { title: '拍照', detail: '打开相机拍摄', icon: 'camera' },
  photos: { title: '从相册选择', detail: '选择已有照片', icon: 'image' },
  files: { title: '选择文件', detail: '浏览设备中的文件', icon: 'folder' },
}
let disposed = false
let pending: AbortController | undefined
async function click() {
  if (props.disabled || busy.value || choosing.value) {
    return
  }
  if (props.source && props.sources) {
    emit('error', '文件选择来源配置无效')
    return
  }
  supported.value = undefined
  if (props.beforeSelect || (props.sources && (props.availableSources || props.select.pickerSources))) {
    busy.value = true
    try {
      if (props.beforeSelect && !(await props.beforeSelect())) {
        return
      }
      if (props.availableSources && props.sources) {
        const available = await props.availableSources()
        supported.value = available.length === 1 && available[0] === 'files' && props.sources.includes('photos')
          ? ['files']
          : [...new Set(props.sources)].filter((item) => available.includes(item))
      } else if (props.sources && props.select.pickerSources) {
        const choices = props.select.pickerSources({ sources: props.sources, accept: props.accept })
        supported.value = Array.isArray(choices) ? choices : await choices
      }
    } catch (error) {
      if (disposed) {
        return
      }
      emit('error', error instanceof Error ? error.message : '暂不可用')
      return
    } finally {
      busy.value = false
    }
  }
  if (disposed || props.disabled) {
    return
  }
  if (props.sources && !menuSources.value.length) {
    emit('error', '当前设备没有可用的选择来源')
    return
  }
  if (menuSources.value.length > 1) {
    choosing.value = true
    return
  }
  await select(menuSources.value[0])
}
async function choose(source: PickerSource) {
  choosing.value = false
  await nextTick()
  await select(source)
}
watch(() => props.disabled, (disabled) => {
  if (disabled) {
    choosing.value = false
  }
})
async function select(source?: PickerSource) {
  if (props.disabled || busy.value) {
    return
  }
  const controller = new AbortController()
  pending = controller
  busy.value = true
  try {
    const imageFallback = source === 'files' && props.sources && !props.sources.includes('files')
    const accept = props.accept || (imageFallback ? 'image/*' : undefined)
    const files = await props.select({ accept, multiple: props.multiple, ...(source ? { sources: [source] } : props.sources ? { sources: props.sources } : { source: props.source }) }, { signal: controller.signal })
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
onBeforeUnmount(() => {
  disposed = true
  pending?.abort()
})
defineExpose({ click })
</script>

<template>
  <button
    v-if="$slots.default"
    v-bind="$attrs"
    type="button"
    :disabled="disabled || busy || choosing"
    :aria-haspopup="menuSources.length > 1 ? 'dialog' : undefined"
    :aria-expanded="menuSources.length > 1 ? choosing : undefined"
    @click="click"
  ><slot /></button>
  <BottomSheet
    :open="choosing"
    :title="accept?.startsWith('image/') ? '添加图片' : '添加附件'"
    bottom
    @close="choosing = false"
  >
    <div class="file-source-options">
      <button
        v-for="item in menuSources"
        :key="item"
        type="button"
        class="file-source-option"
        @click="choose(item)"
      >
        <span class="file-source-icon"><AppIcon :name="sourceLabels[item].icon" :size="24" /></span>
        <span><strong>{{ sourceLabels[item].title }}</strong><small>{{ sourceLabels[item].detail }}</small></span>
        <AppIcon name="right" :size="17" />
      </button>
    </div>
    <template #footer><button
      type="button"
      class="button button-secondary file-source-cancel"
      @click="choosing = false"
    >取消</button></template>
  </BottomSheet>
</template>

<style scoped>
.file-source-options {
  display: grid;
  gap: 8px;
}
.file-source-option {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 14px;
  border: 1px solid var(--line, #e5e9ee);
  border-radius: 13px;
  background: #fafcfc;
  color: var(--ink);
  text-align: left;
}
.file-source-option > span:nth-child(2) {
  flex: 1;
}
.file-source-option strong {
  display: block;
  font-size: 15px;
  font-weight: 600;
}
.file-source-option small {
  display: block;
  margin-top: 5px;
  font-size: 12px;
  color: var(--muted);
}
.file-source-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: #eaf4f1;
  color: var(--accent, #137b72);
}
.file-source-cancel {
  width: 100%;
}
</style>
