<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { copyText } from '../clipboard'
import { hasWindowBar } from '../viewport'
import { beginFileDrag, endFileDrag, fileDrag, finishFileDrag, prepareFileDrag } from './fileDrag'
import { chooseFileReceiver } from './incomingShares'
import { filePanel } from './workspacePanel'
import { clipboardRoutes, currentFileRoutes, exportWorkspaceFile } from './workspaceRoutes'

const PdfPreview = defineAsyncComponent(() => import('./PdfPreview.vue'))
const url = ref('')
const text = ref('')
const error = ref('')
const zoom = ref(false)
const busy = ref(false)
const shareFailed = ref(false)
const routes = computed(() => filePanel.value?.file && currentFileRoutes(filePanel.value.file))
const saveLabel = computed(() => routes.value?.save === 'download' ? '下载文件' : '另存为')
const unavailable = computed(() => {
  const panel = filePanel.value
  if (!panel || panel.action === 'preview') {
    return ''
  }
  if (panel.action === 'share') {
    return routes.value?.share ? '' : '当前环境不支持分享此文件。'
  }
  if (panel.action === 'save') {
    return routes.value?.save ? '' : '当前环境不支持保存文件。'
  }
  const clipboard = clipboardRoutes(navigator.clipboard, globalThis.ClipboardItem, typeof document.execCommand === 'function')
  if (panel.action === 'read') {
    return clipboard.read ? '' : '当前环境不支持读取剪贴板，请在应用内手动粘贴。'
  }
  if (typeof panel.value === 'string') {
    return clipboard.text ? '' : '请选中下方文字手动复制。'
  }
  return clipboard.png ? '' : '当前环境不支持复制图片。'
})
const labels = { read: '读取剪贴板', write: '复制到剪贴板', preview: '附件预览', save: '另存为', share: '分享文件' }
watch(filePanel, async (panel, _, onCleanup) => {
  fileDrag.value = undefined
  busy.value = false
  url.value = ''
  text.value = ''
  error.value = ''
  zoom.value = false
  shareFailed.value = false
  if (panel?.action !== 'preview' || !panel.file) {
    return
  }
  const f = panel.file
  const objectUrl = URL.createObjectURL(f)
  onCleanup(() => URL.revokeObjectURL(objectUrl))
  url.value = objectUrl
  if (f.type.startsWith('text/') || /\.(?:txt|md|csv|json)$/i.test(f.name)) {
    const content = await f.slice(0, 512000).text()
    if (filePanel.value === panel) {
      text.value = content + (f.size > 512000 ? '\n…（预览已截断）' : '')
    }
  }
})
function dragSupported() {
  return hasWindowBar.value && 'draggable' in HTMLElement.prototype && window.matchMedia('(any-pointer: fine)').matches
}
async function perform(action?: 'save' | 'share' | 'open-with' | 'drag') {
  const p = filePanel.value
  if (!p || busy.value) {
    return
  }
  busy.value = true
  error.value = ''
  const operation = action || p.action
  try {
    p.check()
    if (operation === 'preview') {
      return p.finish(true)
    }
    if (operation === 'open-with' && p.file) {
      chooseFileReceiver(p.file)
      return p.finish(true)
    }
    if (operation === 'drag' && p.file && p.windowKey) {
      if (!dragSupported()) {
        chooseFileReceiver(p.file)
        return p.finish(true)
      }
      prepareFileDrag(p.windowKey, p.file, p.check, () => p.finish(true))
      return
    }
    if (operation === 'write') {
      if (typeof p.value === 'string') {
        await copyText(p.value)
      } else {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': p.value! })])
      }
    } else if (operation === 'read') {
      const items = typeof navigator.clipboard.read === 'function' ? await navigator.clipboard.read() : []
      const png = items.find((i) => i.types.includes('image/png'))
      const plain = items.find((i) => i.types.includes('text/plain'))
      const result = { text: plain ? await (await plain.getType('text/plain')).text() : items.length || !navigator.clipboard.readText ? '' : await navigator.clipboard.readText(), image: png && await png.getType('image/png') }
      p.check()
      if (filePanel.value === p) {
        p.finish(result)
      }
      return
    } else if (operation === 'save' || operation === 'share') {
      const done = await exportWorkspaceFile(p.file!, operation, p.signal, p.check)
      if (filePanel.value === p) {
        p.finish(done && (p.action !== 'share' || operation === 'share'))
      }
      return
    }
    if (filePanel.value === p) {
      p.finish(true)
    }
  } catch (cause) {
    if (filePanel.value !== p) {
      return
    }
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      p.finish(p.action === 'read' ? null : false)
    } else {
      if (operation === 'share') {
        shareFailed.value = true
      }
      error.value = cause instanceof DOMException && cause.name === 'NotAllowedError' ? '系统未允许此操作，请检查权限后重试。' : cause instanceof Error ? cause.message : '操作失败'
    }
  } finally {
    if (filePanel.value === p) {
      busy.value = false
    }
  }
}
</script>

<template>
  <Modal
    :open="!!filePanel && !fileDrag"
    :title="filePanel ? labels[filePanel.action] : ''"
    @close="filePanel?.finish(filePanel.action === 'read' ? null : false)"
  >
    <template v-if="filePanel">
      <p>{{ filePanel.app }} · {{ filePanel.file?.name || labels[filePanel.action] }}</p>
      <div v-if="filePanel.action === 'preview'" class="workspace-preview">
        <img
          v-if="/^image\/(png|jpeg|gif|webp|avif|bmp)$/i.test(filePanel.file?.type || '')"
          :src="url"
          :class="{ zoom }"
          alt="附件图片"
          @click="zoom = !zoom"
        >
        <PdfPreview v-else-if="filePanel.file?.type === 'application/pdf'" :file="filePanel.file" />
        <pre v-else-if="text">{{ text }}</pre>
        <p v-else>此文件暂无可显示的预览。</p>
      </div>
      <p v-if="unavailable">{{ unavailable }}</p>
      <FormControl
        v-if="filePanel.action === 'write' && typeof filePanel.value === 'string' && (unavailable || error)"
        :model-value="filePanel.value"
        aria-label="手动复制内容"
        multiline
        readonly
      />
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <button
        v-if="routes?.save && (filePanel?.action === 'preview' || (filePanel?.action === 'share' && (shareFailed || unavailable)))"
        class="button"
        :disabled="busy"
        @click="perform('save')"
      >{{ saveLabel }}</button>
      <button
        v-if="filePanel?.action === 'preview' && routes?.share"
        class="button"
        :disabled="busy"
        @click="perform('share')"
      >分享</button>
      <button
        v-if="filePanel?.action === 'preview'"
        class="button button-secondary"
        :disabled="busy"
        @click="perform('open-with')"
      >打开方式</button>
      <button
        v-if="filePanel?.action === 'preview' && filePanel.windowKey && dragSupported()"
        class="button button-secondary"
        :disabled="busy"
        @click="perform('drag')"
      >拖放到其他应用</button>
      <button
        v-if="unavailable"
        class="button button-secondary"
        :disabled="busy"
        @click="filePanel?.finish(filePanel.action === 'read' ? null : false)"
      >关闭</button>
      <button
        v-else
        class="button"
        :disabled="busy"
        @click="perform()"
      >{{ filePanel?.action === 'preview' ? '完成' : filePanel?.action === 'save' ? saveLabel : '继续' }}</button></template>
  </Modal>
  <Teleport to="body">
    <section
      v-if="fileDrag"
      class="workspace-file-drag"
      aria-label="在应用间传递文件"
    >
      <div
        class="workspace-file-handle"
        draggable="true"
        @dragstart="beginFileDrag"
        @dragend="endFileDrag"
      >{{ fileDrag.share.files[0]?.name }}</div>
      <p v-if="fileDrag.error" role="alert">{{ fileDrag.error }}</p>
      <p v-else>把文件拖到另一个已打开的窗口。</p>
      <div class="workspace-file-actions">
        <button
          type="button"
          class="button button-secondary"
          @click="filePanel?.finish(false)"
        >取消</button>
        <button
          type="button"
          class="button"
          @click="finishFileDrag()"
        >打开方式</button>
      </div>
    </section>
  </Teleport>
</template>

<style scoped>
.workspace-preview {
  max-height: 60dvh;
  overflow: auto;
}
.workspace-preview img {
  max-width: 100%;
  cursor: zoom-in;
}
.workspace-preview img.zoom {
  max-width: none;
  cursor: zoom-out;
}
.workspace-preview iframe {
  width: 100%;
  height: 58dvh;
  border: 0;
}
.workspace-preview pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.workspace-file-drag {
  position: fixed;
  z-index: 80;
  inset-block-start: calc(var(--tbox-topbar-bottom) + 12px);
  inset-inline-end: 16px;
  width: min(300px, calc(100% - 32px));
  padding: 12px;
  border: 1px solid var(--border, #e4e8ec);
  border-radius: 12px;
  background: var(--surface, #fff);
  box-shadow: 0 8px 24px #0d213a30;
}
.workspace-file-handle {
  padding: 8px;
  border: 1px dashed var(--accent, #315d50);
  border-radius: 8px;
  overflow-wrap: anywhere;
  cursor: grab;
}
.workspace-file-drag p {
  margin: 8px 0;
  font-size: 13px;
}
.workspace-file-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
