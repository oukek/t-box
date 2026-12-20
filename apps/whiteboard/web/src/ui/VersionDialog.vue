<script setup lang="ts">
import type { Board } from '@t-box/whiteboard-contracts'
import type { Library, Version } from '../storage/library'
import type { LocalEntry } from '../storage/local'
import { Modal } from '@t-box/ui-kit'
import { onMounted, ref, shallowRef } from 'vue'
import Thumbnail from '../drawing/Thumbnail.vue'

const props = defineProps<{ library: Library, entry: LocalEntry }>()
const emit = defineEmits<{ close: [], restore: [Board, Record<string, string>, boolean], name: [] }>()
const versions = ref<Version[]>([])
const selected = ref<Version>()
const board = shallowRef<Board>()
const images = shallowRef<Record<string, string>>({})
const warning = ref('')
let ticket = 0
async function read(v: Version) {
  const serial = ++ticket
  selected.value = v
  board.value = undefined
  try {
    const doc = await props.library.version(props.entry.id, v)
    const sources = await props.library.images(doc)
    if (serial !== ticket) {
      return
    }
    images.value = sources
    board.value = doc
  } catch {
    if (serial === ticket) {
      warning.value = '无法读取这个版本，请检查网络或选择其他版本。'
    }
  }
}
onMounted(async () => {
  try {
    versions.value = await props.library.versions(props.entry)
  } catch {
    versions.value = props.entry.versions.map((v) => ({ ...v, location: 'local' }))
    warning.value = '暂时无法读取账号历史，当前仅列出已存入本机的版本。'
  }
  const current = versions.value.find(isCurrent) ?? versions.value[0]
  if (current) {
    void read(current)
  }
})
function isCurrent(version: Version) {
  return version.location === 'local' && version.revision === props.entry.revision
}
function apply(copy: boolean) {
  if (board.value) {
    emit('restore', board.value, images.value, copy)
  }
}
</script>

<template>
  <Modal
    :open="true"
    title="历史版本"
    @close="emit('close')"
  >
    <div class="preview">
      <Thumbnail
        v-if="board"
        :doc="board"
        :images="images"
        :background="board.background"
      /><span
        v-else
        class="spinner"
      />
    </div>
    <div class="form-line">
      <small>恢复会生成新版本，保留当前内容。</small><button class="link" @click="emit('name')">保存命名版本</button>
    </div>
    <div class="versions">
      <button
        v-for="v in versions"
        :key="v.location + v.revision"
        :aria-pressed="v.location === selected?.location && v.revision === selected.revision"
        @click="read(v)"
      >
        <strong>{{ v.label || '自动保存' }} {{ isCurrent(v) ? '· 当前' : '' }}</strong><small>{{ new Date(v.updated).toLocaleString('zh-CN') }}</small>
      </button>
    </div>
    <template #footer><button
      class="btn"
      :disabled="!board"
      @click="apply(true)"
    >另存副本</button><button
      class="btn primary"
      :disabled="!board || (selected && isCurrent(selected))"
      @click="apply(false)"
    >
      恢复此版本
    </button></template>
  </Modal>
  <Modal
    :open="!!warning"
    title="历史版本"
    @close="warning = ''"
  ><p>{{ warning }}</p></Modal>
</template>

<style scoped>
.preview {
  height: min(210px, 29vh);
  border: 1px solid var(--line);
  border-radius: 10px;
  overflow: hidden;
  margin-bottom: 12px;
  display: grid;
  place-items: center;
}
.versions {
  margin-top: 10px;
  max-height: min(28vh, 240px);
  overflow: auto;
}
.versions button {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  text-align: left;
  width: 100%;
  padding: 10px;
  border-radius: 9px;
  overflow-wrap: anywhere;
}
.versions button[aria-pressed='true'] {
  background: var(--tint);
  color: var(--accent);
}
</style>
