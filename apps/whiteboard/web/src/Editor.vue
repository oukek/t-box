<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Board } from '@t-box/whiteboard-contracts'
import type { TemplateId } from './diagram/templates'
import type { Fragment } from './drawing/document'
import type { Library } from './storage/library'
import type { LocalEntry } from './storage/local'
import { Modal } from '@t-box/ui-kit'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import DiagramDialog from './diagram/DiagramDialog.vue'
import { makeTemplate, templateName } from './diagram/templates'
import BoardStage from './drawing/BoardStage.vue'
import { block, isLabel } from './drawing/document'
import { createEditor } from './drawing/editor'
import { output } from './drawing/export'
import { fullBounds } from './drawing/geometry'
import { normalizeImage } from './storage/media'
import ExportDialog from './ui/ExportDialog.vue'
import Glyph from './ui/Glyph.vue'
import PaperDialog from './ui/PaperDialog.vue'
import StyleDialog from './ui/StyleDialog.vue'
import TemplateGrid from './ui/TemplateGrid.vue'
import TitleDialog from './ui/TitleDialog.vue'
import ToolRail from './ui/ToolRail.vue'
import VersionDialog from './ui/VersionDialog.vue'

const props = defineProps<{
  initial: Board
  entry?: LocalEntry
  client: AppClient
  library: Library
  images: Record<string, string>
  status: string
  ai: boolean
  quick: boolean
  initialText?: string
  saveFailed: boolean
}>()
const emit = defineEmits<{
  change: [Board]
  notify: [string]
  back: []
  save: [Board, string?]
  cloud: [Board]
  copy: [Board]
  newBoard: []
  check: []
  media: [Record<string, string>]
  openFile: [File]
  restore: [Board]
}>()
const notify = (s: string) => emit('notify', s)
const ed = createEditor(props.initial, (d) => emit('change', d), notify)
const { doc, item, edge, selected, selectedItems, editing, undoList, redoList, tree, tool } = ed
const stage = ref<InstanceType<typeof BoardStage>>()
const panel = ref<
  | '' |
  'rename' |
  'style' |
  'templates' |
  'paper' |
  'export' |
  'diagram' |
  'history' |
  'version' |
  'help' |
  'menu' |
  'arrange' |
  'cloud'
>('')
const diagramMode = ref<'ai' | 'text' | 'json'>('text')
const input = ref('')
const busy = ref('')
let disposed = false
const zoom = computed(() => Math.round((stage.value?.stage.scale ?? 1) * 100))
const activeKey = computed(() => !!item.value || !!edge.value)
function save(label?: string) {
  ed.finishText()
  emit('save', doc.value, label)
}
function openGenerator(value = '', mode: 'ai' | 'text' | 'json' = 'text') {
  input.value = value
  diagramMode.value = mode
  panel.value = 'diagram'
}
function insert(f: Fragment, title?: string) {
  panel.value = ''
  stage.value?.place(f, true, title)
}
function template(key: TemplateId) {
  insert(makeTemplate(key, window.innerWidth <= 540), templateName(key))
}
function arrange(horizontal: boolean) {
  if (ed.arrange(horizontal)) {
    panel.value = ''
    stage.value?.fit()
  }
}
function restore(board: Board, images: Record<string, string>, copy: boolean) {
  panel.value = ''
  emit('media', images)
  if (copy) {
    emit('copy', board)
  } else if (ed.commit(board)) {
    ed.select()
    stage.value?.fit()
    emit('restore', board)
  }
}
async function addFiles(files: File[]) {
  if (!files.length || busy.value) {
    return
  }
  const file = files[0]
  if (/\.arkboard$/i.test(file.name)) {
    emit('openFile', file)
    return
  }
  if (/\.json$/i.test(file.name)) {
    if (file.size > 120000) {
      notify('图形规范文件过大')
      return
    }
    openGenerator(await file.text(), 'json')
    return
  }
  busy.value = '正在处理图片…'
  try {
    const f: Fragment = { blocks: [], links: [] }
    let x = 0
    for (const image of files.slice(0, 10)) {
      const { source, hash, w, h } = await normalizeImage(props.client, image)
      if (disposed) {
        return
      }
      await props.library.local.addAsset(hash, source)
      if (disposed) {
        return
      }
      emit('media', { [hash]: source })
      const scale = Math.min(1, 520 / w, 360 / h)
      f.blocks.push(block('image', x, 0, w * scale, h * scale, '', { asset: hash }))
      x += w * scale + 20
    }
    stage.value?.place(f, doc.value.blocks.length === 0)
  } catch (e) {
    notify(e instanceof Error ? e.message : '无法添加图片')
  } finally {
    busy.value = ''
  }
}
function pasteText(value: string) {
  if (!value.trim()) {
    return
  }
  if (value.includes('->') || value.includes('→') || value.trimStart().startsWith('{')) {
    openGenerator(value, value.trimStart().startsWith('{') ? 'json' : 'text')
    return
  }
  const lines = value.split(/\r?\n/).filter((s) => s.trim())
  if (lines.length > 60 || lines.some((s) => s.length > 4000)) {
    notify('请分批粘贴，最多 60 行')
    return
  }
  const notes = lines.map((text, i) =>
    block('note', (i % 4) * 204, Math.floor(i / 4) * 170, 186, 145, text.trim()),
  )
  stage.value?.place({ blocks: notes, links: [] }, lines.length > 1)
}
async function copyPng() {
  busy.value = '正在生成图片…'
  try {
    await output(
      props.client,
      'copy',
      doc.value,
      props.images,
      selectedItems.value.map((b) => b.id),
      { padding: 24, factor: 2, selection: true, transparent: false },
    )
    notify('图片已复制')
  } catch (e) {
    notify(e instanceof Error ? e.message : '复制失败，请选择导出')
  } finally {
    busy.value = ''
  }
}
async function pasteClipboard() {
  panel.value = ''
  try {
    const data = await props.client.clipboard.read()
    if (data?.image) {
      await addFiles([new File([data.image], '图片.png', { type: data.image.type })])
    } else if (data?.text) {
      pasteText(data.text)
    } else {
      notify('剪贴板里没有图片或文字')
    }
  } catch {
    notify('无法读取剪贴板，请在画布中直接粘贴')
  }
}
function menu() {
  ed.finishText()
  panel.value = 'menu'
}
function close() {
  panel.value = ''
}
function edit() {
  if (selected.value[0]) {
    ed.startText(selected.value[0])
  }
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
    panel.value = ''
  }
}
function focusScene() {
  if (!selectedItems.value.length) {
    stage.value?.fit()
    return
  }
  stage.value?.fit(fullBounds({ blocks: selectedItems.value, links: [] }))
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  if (props.initialText) {
    openGenerator(props.initialText)
  } else if (props.quick && !doc.value.blocks.length) {
    ed.choose('pen')
  }
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('keydown', onKey)
})
defineExpose({
  finish: async () => {
    ed.finishText()
    await nextTick()
    return doc.value
  },
  doc,
})
</script>

<template>
  <section class="editor">
    <header class="doc-bar">
      <button
        class="icon-btn"
        aria-label="返回画板库"
        title="返回画板库"
        @click="emit('back')"
      >
        <Glyph name="back" />
      </button>
      <button
        class="doc-name"
        title="重命名画板"
        @click="panel = 'rename'"
      >
        <strong>{{ doc.title }}</strong><small :class="{ warn: saveFailed }">{{ status }}</small>
      </button>
      <div class="inline-tools">
        <button
          class="icon-btn"
          title="撤销"
          aria-label="撤销"
          :disabled="!undoList.length"
          @click="ed.undo()"
        >
          <Glyph name="undo" />
        </button>
        <button
          class="icon-btn"
          title="重做"
          aria-label="重做"
          :disabled="!redoList.length"
          @click="ed.undo(true)"
        >
          <Glyph name="redo" />
        </button>
        <i />
        <button
          class="btn compact add-diagram"
          :title="ai ? '生成图形' : '文字转图'"
          :aria-label="ai ? '生成图形' : '文字转图'"
          @click="openGenerator('', ai ? 'ai' : 'text')"
        >
          <Glyph :name="ai ? 'sparkle' : 'arrange'" :size="17" /><span>{{
            ai ? '生成图形' : '文字转图'
          }}</span>
        </button>
        <button
          class="icon-btn"
          title="添加模板"
          aria-label="添加模板"
          @click="panel = 'templates'"
        >
          <Glyph name="grid" />
        </button>
        <button
          class="btn primary compact export-action"
          title="导出画板"
          aria-label="导出画板"
          @click="panel = 'export'"
        >
          <Glyph name="export" :size="16" /><span>导出</span>
        </button>
        <button
          class="icon-btn"
          aria-label="更多操作"
          title="更多操作"
          @click="menu"
        >
          <Glyph name="more" />
        </button>
      </div>
    </header>
    <div class="scene">
      <BoardStage
        ref="stage"
        :editor="ed"
        :images="images"
        @save="save()"
        @notify="notify"
        @new-board="emit('newBoard')"
        @copy="copyPng"
        @text="pasteText"
        @files="addFiles"
        @menu="menu"
      />
      <ToolRail
        v-if="!editing"
        :client="client"
        :editor="ed"
        @style="panel = 'style'"
        @files="addFiles"
        @notify="notify"
      />
      <div v-if="!editing" class="zoom pop">
        <button
          title="缩小"
          aria-label="缩小"
          @click="stage?.zoom(0.8)"
        >
          <Glyph name="minus" :size="15" />
        </button>
        <button
          title="适应全图"
          aria-label="适应全图"
          @click="stage?.fit()"
        >{{ zoom }}%</button>
        <button
          title="放大"
          aria-label="放大"
          @click="stage?.zoom(1.25)"
        >
          <Glyph name="plus" :size="15" />
        </button>
        <button
          title="定位选区"
          aria-label="定位选区"
          @click="focusScene"
        >
          <Glyph name="fit" :size="15" />
        </button>
      </div>
      <div v-if="!editing && selected.length && tool === 'select'" class="context-bar pop">
        <button
          title="样式与排版"
          aria-label="样式与排版"
          @click="panel = 'style'"
        >
          <Glyph name="sliders" :size="17" /><span>样式</span>
        </button>
        <button v-if="item?.locked" @click="ed.patch({ locked: false }, true)">解锁</button>
        <template v-else>
          <button v-if="activeKey && (edge || (item && isLabel(item)))" @click="edit">改字</button>
          <button v-if="edge && edge.sequence === undefined" @click="ed.insertStep()">插入步骤</button>
          <button v-if="tree && item" @click="ed.add(item.id, 'right', true)">子主题</button>
          <button
            v-if="item && doc.links.some((e) => e.tree && e.from === item?.id)"
            @click="ed.patch({ collapsed: !item?.collapsed })"
          >
            {{ item.collapsed ? '展开' : '折叠' }}
          </button>
          <button
            v-if="selectedItems.length"
            title="复制一份"
            aria-label="复制一份"
            @click="ed.duplicateSelection"
          >
            <Glyph name="copy" :size="17" />
          </button>
          <button
            title="删除"
            aria-label="删除"
            @click="ed.erase"
          ><Glyph name="trash" :size="17" /></button>
        </template>
      </div>
      <div v-else-if="!editing" class="corner pop">
        <button
          aria-label="画布背景"
          title="画布背景"
          @click="panel = 'paper'"
        >
          <Glyph name="paint" :size="17" />
        </button>
        <button
          aria-label="使用帮助"
          title="使用帮助"
          @click="panel = 'help'"
        >?</button>
      </div>
      <button
        v-if="saveFailed"
        class="retry btn"
        @click="save()"
      >重试保存</button>
    </div>
  </section>
  <Modal
    :open="panel === 'menu'"
    title="画板操作"
    @close="close"
  >
    <div class="board-menu">
      <button
        @click="() => { close(); save() }"
      >
        <Glyph name="check" />立即保存
      </button>
      <button v-if="entry" @click="panel = 'history'"><Glyph name="history" />历史版本</button>
      <button v-if="library.cloud && entry?.remote === undefined" @click="panel = 'cloud'">
        <Glyph name="cloud" />存入账号库
      </button>
      <button @click="panel = 'version'"><Glyph name="star" />保存命名版本</button>
      <button
        @click="() => { close(); emit('copy', doc) }"
      >
        <Glyph name="copy" />另存副本
      </button>
      <button
        @click="() => { close(); emit('newBoard') }"
      >
        <Glyph name="plus" />新建画板
      </button>
      <button @click="panel = 'paper'"><Glyph name="paint" />画布背景</button>
      <button @click="panel = 'arrange'"><Glyph name="arrange" />自动排版</button>
      <button
        @click="() => { close(); ed.selectAll() }"
      >
        <Glyph name="select" />全选图形
      </button>
      <button @click="pasteClipboard"><Glyph name="image" />从剪贴板粘贴</button>
      <button
        @click="() => { close(); copyPng() }"
      >
        <Glyph name="export" />复制为图片
      </button>
      <button @click="panel = 'help'"><Glyph name="document" />操作说明</button>
      <button
        v-if="stage"
        :aria-pressed="stage.snap"
        @click="stage.snap = !stage.snap"
      >
        <Glyph name="grid" />对齐吸附{{ stage.snap ? ' · 开' : ' · 关' }}
      </button>
    </div>
  </Modal>
  <Modal
    :open="panel === 'arrange'"
    title="自动排版"
    @close="close"
  >
    <p>
      整理{{
        selected.length ? '选中节点及子分支' : '全图节点'
      }}，保留连线。锁定对象、画框和手绘笔迹保持原位。
    </p>
    <template #footer><button class="btn" @click="arrange(false)">从上到下</button><button class="btn primary" @click="arrange(true)">从左到右</button></template>
  </Modal>
  <Modal
    :open="panel === 'cloud'"
    title="存入账号画板库"
    @close="close"
  >
    <p>当前原稿和其中的图片将上传到你的账号，后续修改会自动同步。已经存在的本机历史版本仍留在本机。</p>
    <template #footer><button class="btn" @click="close">取消</button><button
      class="btn primary"
      @click="() => { close(); emit('cloud', doc) }"
    >
      存入账号库
    </button></template>
  </Modal>
  <Modal
    :open="panel === 'help'"
    title="画板操作说明"
    @close="close"
  >
    <div class="help">
      <p><b>移动和缩放</b> 双指捏合缩放，滚动平移，或按住空格拖动。按 ⌘ / Ctrl 加滚轮缩放。</p>
      <p>
        <b>编辑</b> 双击图形或连线改字。拖动空白处框选，按 Shift 多选。⌘ / Ctrl + Z 撤销，Shift + Z 重做。
      </p>
      <p><b>画流程</b> 点节点旁的加号新增步骤，拖向已有节点连线。点连线可添加条件和中间步骤。</p>
      <p><b>思维导图</b> Tab 增加子项，Enter 增加同级，空格折叠分支。把子节点拖到另一个节点上可调整上级。</p>
      <p><b>随手画</b> P 画笔，M 荧光笔，E 整笔擦除，V 返回选择。可直接粘贴截图或文字。</p>
    </div>
  </Modal>
  <Modal
    :open="panel === 'templates'"
    title="添加模板"
    class="templates-dialog"
    @close="close"
  ><TemplateGrid
    v-if="panel === 'templates'"
    @select="template"
  /></Modal>
  <Modal
    :open="!!busy"
    title="请稍候"
    busy
    hide-close
  ><div class="working"><span class="spinner" />{{ busy }}</div></Modal>
  <StyleDialog
    v-if="panel === 'style'"
    :editor="ed"
    @close="close"
  />
  <PaperDialog
    v-if="panel === 'paper'"
    :paper="doc.paper"
    :background="doc.background"
    @close="close"
    @apply="
      (paper, background) => {
        ed.update((d) => {
          d.paper = paper
          d.background = background
        })
        close()
      }
    "
  />
  <DiagramDialog
    v-if="panel === 'diagram'"
    :initial="input"
    :ai="ai"
    :mode="diagramMode"
    :client="client"
    @close="close"
    @insert="insert"
    @check="emit('check')"
  />
  <TitleDialog
    v-if="panel === 'rename'"
    title="重命名画板"
    :value="doc.title"
    @close="close"
    @submit="
      (title) => {
        ed.update((d) => {
          d.title = title
        })
        close()
      }
    "
  />
  <TitleDialog
    v-if="panel === 'version'"
    title="保存命名版本"
    value=""
    :max="60"
    @close="close"
    @submit="
      (title) => {
        close()
        save(title)
      }
    "
  />
  <VersionDialog
    v-if="panel === 'history' && entry"
    :library="library"
    :entry="entry"
    @close="close"
    @name="panel = 'version'"
    @restore="restore"
  />
  <ExportDialog
    v-if="panel === 'export'"
    :board="doc"
    :selected="selectedItems.map((b) => b.id)"
    :images="images"
    :client="client"
    @close="close"
    @notify="notify"
  />
</template>

<style src="./ui/editor.css"></style>
