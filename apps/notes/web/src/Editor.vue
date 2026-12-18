<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Block, Note, TextKind } from '@t-box/notes-contracts'
import { validate } from '@t-box/notes-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { nextTick, onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import CreateEvent from './CreateEvent.vue'

const props = defineProps<{ quick?: boolean, client: AppClient, note: Note, status: string, updated: string, purgeDisabled: boolean, canOpenWindow: boolean, openWindowDisabled: boolean }>()
const emit = defineEmits<{ change: [Note], back: [], move: [], remove: [], purge: [], openWindow: [] }>()
const schedule = ref(false)
const body = ref<HTMLElement>()
const current = ref('')
const preview = ref<Block>()
const picker = ref<InstanceType<typeof FileTrigger>>()
const menu = ref<'' | 'format' | 'more'>('')
const message = ref('')
const processing = ref(false)
const canOpenWith = ref(false)
// Older WebViews lack CSS field-sizing. Keep wrapped paragraphs fully visible there.
let observer: ResizeObserver | undefined
function fitFields() {
  if (CSS.supports('field-sizing', 'content') || !body.value) {
    return
  }
  for (const field of body.value.querySelectorAll('textarea')) {
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }
}
onMounted(() => {
  void props.client.runtime.supports('links.openWith').then((supported) => {
    canOpenWith.value = supported
  }).catch(() => {})
  if (body.value && !CSS.supports('field-sizing', 'content')) {
    observer = new ResizeObserver(fitFields)
    observer.observe(body.value)
  }
})
onUpdated(fitFields)
let alive = true
onBeforeUnmount(() => {
  observer?.disconnect()
  alive = false
})
async function openLinkWith(url: string) {
  message.value = ''
  try {
    await props.client.links.openWith(url)
  } catch (cause) {
    if ((cause as { code?: string }).code !== 'REQUEST_CANCELLED') {
      message.value = cause instanceof Error ? cause.message : '无法打开链接'
    }
  }
}
const formats: [TextKind, string][] = [['paragraph', '正文'], ['heading', '小标题'], ['bold', '粗体段落'], ['bullet', '项目列表'], ['number', '编号列表'], ['check', '核对清单']]
function block(kind: Block['kind'] = 'paragraph', text = ''): Block {
  return { id: crypto.randomUUID(), kind, text, checked: false }
}
function patch(fields: Partial<Note>) {
  emit('change', { ...props.note, ...fields })
}
function update(id: string, fields: Partial<Block>) {
  patch({ blocks: props.note.blocks.map((b) => b.id === id ? { ...b, ...fields } : b) })
}
function field(id: string) {
  return body.value?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-field="${id}"]`)
}
function focus(id: string, at?: number) {
  nextTick(() => {
    const el = field(id)
    if (!el) {
      return
    }
    el.focus()
    if (at !== undefined) {
      el.setSelectionRange(at, at)
    }
  })
}
function start() {
  focus(props.note.title ? props.note.blocks[0]?.id ?? 'title' : 'title')
}
defineExpose({ start })
function format(kind: TextKind) {
  menu.value = ''
  const target = props.note.blocks.find((b) => b.id === current.value) ?? props.note.blocks.find((b) => b.kind === 'paragraph' && !b.text)
  if (!target || target.kind === 'image') {
    const next = block(kind)
    patch({ blocks: [...props.note.blocks, next] })
    focus(next.id)
  } else {
    update(target.id, { kind: target.kind === kind ? 'paragraph' : kind, checked: false })
    focus(target.id)
  }
}
function titleEnter(e: KeyboardEvent) {
  if (e.isComposing) {
    return
  }
  e.preventDefault()
  if (!props.note.blocks.length) {
    const first = block()
    patch({ blocks: [first] })
    focus(first.id)
  } else {
    focus(props.note.blocks[0]!.id, 0)
  }
}
function key(e: KeyboardEvent, b: Block, index: number) {
  if (e.isComposing || props.note.deleted) {
    return
  }
  const el = e.target as HTMLTextAreaElement
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    if (!b.text && ['check', 'bullet', 'number'].includes(b.kind)) {
      update(b.id, { kind: 'paragraph', checked: false })
      return
    }
    const next = block(['check', 'bullet', 'number'].includes(b.kind) ? b.kind : 'paragraph', b.text.slice(el.selectionEnd))
    const blocks = [...props.note.blocks]
    blocks.splice(index, 1, { ...b, text: b.text.slice(0, el.selectionStart) }, next)
    patch({ blocks })
    focus(next.id, 0)
  } else if (e.key === 'Backspace' && !b.text && b.kind !== 'image' && index > 0) {
    e.preventDefault()
    const prev = props.note.blocks[index - 1]!
    patch({ blocks: props.note.blocks.filter((row) => row.id !== b.id) })
    focus(prev.id, prev.text.length)
  }
}
function number(index: number) {
  let n = 1
  while (index > 0 && props.note.blocks[--index]?.kind === 'number') {
    n++
  }
  return n
}
async function insertPhotos(files: File[], anchor: string) {
  if (!files.length || processing.value || props.note.deleted) {
    return
  }
  const source = field(anchor)
  const selection = source && {
    start: source.selectionStart ?? 0,
    end: source.selectionEnd ?? 0,
    text: source.value,
  }
  processing.value = true
  message.value = ''
  try {
    const images: Block[] = []
    for (const f of files) {
      if (!f.type.startsWith('image/')) {
        message.value = '请选择图片文件'
        return
      }
      images.push({ ...block('image'), src: await props.client.images.dataUrl(f, { maxWidth: 1280, maxHeight: 1280, quality: 0.72 }) })
    }
    if (!alive || props.note.deleted) {
      return
    }
    const blocks = [...props.note.blocks]
    const i = blocks.findIndex((b) => b.id === anchor)
    const tail = block()
    if (i >= 0) {
      const target = blocks[i]!
      if (target.kind === 'paragraph' && selection?.text === target.text) {
        tail.text = target.text.slice(selection.end)
        blocks[i] = { ...target, text: target.text.slice(0, selection.start) }
      }
      blocks.splice(i + 1, 0, ...images, tail)
      if (!blocks[i]!.text && target.kind === 'paragraph') {
        blocks.splice(i, 1)
      }
    } else {
      blocks.splice(anchor === 'title' ? 0 : blocks.length, 0, ...images, tail)
    }
    const note = { ...props.note, blocks }
    validate(note)
    patch({ blocks })
    focus(tail.id, 0)
  } catch (e) {
    message.value = e instanceof Error ? e.message : '图片无法读取'
  } finally {
    processing.value = false
  }
}
function paste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? [])
  if (files.length) {
    e.preventDefault()
    void insertPhotos(files, current.value)
  }
}
function drop(e: DragEvent) {
  const files = Array.from(e.dataTransfer?.files ?? [])
  if (files.length) {
    e.preventDefault()
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-block]')
    void insertPhotos(files, target?.dataset.block ?? current.value)
  }
}
function toggleMenu(value: 'more' | 'format') {
  menu.value = menu.value === value ? '' : value
}
</script>

<template>
  <section
    class="editor"
    @keydown.esc="menu = ''"
    @paste="paste"
    @dragover.prevent
    @drop="drop"
  >
    <header class="editbar">
      <button
        v-if="quick"
        :disabled="status === '保存中…'"
        @click="emit('back')"
      >完成</button>
      <button
        v-else
        class="back-mobile"
        @click="emit('back')"
      ><AppIcon name="left" :size="16" />备忘录</button>
      <div v-if="!note.deleted" class="writing-tools">
        <button
          aria-label="格式"
          :aria-expanded="menu === 'format'"
          @mousedown.prevent
          @click="toggleMenu('format')"
        ><b class="aa">Aa</b><span>格式</span></button>
        <button
          aria-label="清单"
          @mousedown.prevent
          @click="format('check')"
        ><AppIcon name="task" :size="17" /><span>清单</span></button>
        <button
          aria-label="插入图片"
          :disabled="processing"
          @mousedown.prevent
          @click="picker?.click()"
        ><AppIcon name="image" :size="16" /><span>图片</span></button>
        <div v-if="menu === 'format'" class="popup">
          <button
            v-for="[kind, label] in formats"
            :key="kind"
            @mousedown.prevent
            @click="format(kind)"
          >{{ label }}</button>
        </div>
      </div>
      <small class="save-state" role="status">{{ processing ? '处理图片…' : status }}</small>
      <template v-if="note.deleted">
        <button @click="emit('remove')">恢复</button>
        <button
          class="danger-text"
          :disabled="purgeDisabled"
          @click="emit('purge')"
        >永久删除</button>
      </template>
      <div v-else class="more-wrap">
        <button
          aria-label="笔记操作"
          :aria-expanded="menu === 'more'"
          @click="toggleMenu('more')"
        >•••</button>
        <div v-if="menu === 'more'" class="popup right">
          <template v-if="!note.deleted">
            <button
              v-if="canOpenWindow"
              :disabled="openWindowDisabled"
              @click="menu = ''; emit('openWindow')"
            >在新窗口打开</button>
            <button @click="menu = ''; schedule = true">添加到日历</button>
            <button @click="patch({ pinned: !note.pinned }); menu = ''">{{ note.pinned ? '取消置顶' : '置顶' }}</button>
            <button @click="menu = ''; emit('move')">移到文件夹</button>
          </template>
          <button @click="menu = ''; emit('remove')">移到最近删除</button>
        </div>
      </div>
    </header>
    <div
      v-if="menu"
      class="dismiss"
      @click="menu = ''"
    />
    <article ref="body" class="paper">
      <p class="stamp">{{ new Date(updated).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</p>
      <FormControl
        :model-value="note.title"
        :readonly="note.deleted"
        flat
        class="note-title"
        data-field="title"
        aria-label="第一行标题"
        placeholder="标题"
        maxlength="300"
        @focus="current = 'title'"
        @update:model-value="patch({ title: $event })"
        @keydown.enter="titleEnter"
      />
      <div
        v-for="(b, i) in note.blocks"
        :key="b.id"
        :data-block="b.id"
        class="block"
        :class="[b.kind, { checked: b.kind === 'check' && b.checked }]"
      >
        <template v-if="b.kind === 'image'">
          <figure><button
            class="photo-open"
            aria-label="查看原图"
            @click="preview = b"
          >
            <img :src="b.src" :alt="b.text || '笔记照片'">
          </button></figure>
        </template>
        <FormControl
          v-if="b.kind === 'check'"
          type="checkbox"
          :model-value="b.checked"
          :disabled="note.deleted"
          :aria-label="'勾选 ' + b.text"
          @update:model-value="update(b.id, { checked: $event })"
        />
        <span v-else-if="b.kind === 'bullet' || b.kind === 'number'" class="marker">{{ b.kind === 'bullet' ? '•' : number(i) + '.' }}</span>
        <FormControl
          flat
          multiline
          rows="1"
          :data-field="b.id"
          :aria-label="b.kind === 'image' ? '图片说明' : '段落正文'"
          :readonly="note.deleted"
          :model-value="b.text"
          :placeholder="b.kind === 'image' ? '添加图片说明' : (!note.title && i === 0 ? '开始写…' : '')"
          @focus="current = b.id"
          @keydown="key($event, b, i)"
          @update:model-value="update(b.id, { text: $event })"
        />
        <a
          v-if="/^https?:\/\/\S+$/.test(b.text)"
          :href="b.text"
          target="_blank"
          rel="noreferrer"
        >打开链接 ↗</a>
        <button
          v-if="canOpenWith && /^https?:\/\/\S+$/.test(b.text)"
          type="button"
          class="button button-secondary"
          @click="openLinkWith(b.text)"
        >用应用打开</button>
      </div>
      <p v-if="message" role="alert">{{ message }}</p>
    </article>
    <Modal
      :open="!!preview"
      title="照片"
      @close="preview = undefined"
    >
      <img
        v-if="preview"
        class="full-photo"
        :src="preview.src"
        :alt="preview.text || '笔记照片'"
      >
      <template #footer>
        <button v-if="!note.deleted" @click="patch({ blocks: note.blocks.filter(b => b.id !== preview?.id) }); preview = undefined">移除照片</button>
        <button @click="preview = undefined">完成</button>
      </template>
    </Modal>
    <CreateEvent
      v-if="schedule"
      :client="client"
      :initial-title="note.title"
      @close="schedule = false"
    />
    <FileTrigger
      ref="picker"
      :sources="['photos', 'camera', 'files']"
      :select="client.files.selectLocal"
      accept="image/*"
      multiple
      @error="message = $event"
      @files="insertPhotos($event, current)"
    />
  </section>
</template>
