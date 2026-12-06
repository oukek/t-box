<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { SdkErrorCode } from '@t-box/app-sdk'
import { Modal } from '@t-box/ui-kit'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { copyText } from '../clipboard'
import { openApplication } from '../navigation'
import { identity } from '../session'
import { appCatalog } from './catalog'
import { assignShare, clearAssignedShare, dismissIncoming, filePanel, incomingShare, shareAwaitingReceipt } from './workspacePanel'

const PdfPreview = defineAsyncComponent(() => import('./PdfPreview.vue'))
const url = ref('')
const text = ref('')
const error = ref('')
const zoom = ref(false)
const busy = ref(false)
const labels = { read: '读取剪贴板', write: '复制到剪贴板', preview: '附件预览', save: '另存为', share: '分享文件' }
const targets = computed(() => appCatalog.entries.filter((entry) => {
  const permissions = (entry.installedRelease ?? entry.release).permissions
  const share = incomingShare.value
  return entry.installation?.status === 'active' && share && (!share.text || permissions.includes('shares.receive.text')) && share.files.every((file) => permissions.includes('shares.receive.files') || (file.type.startsWith('image/') && permissions.includes('shares.receive.images')))
}))
watch(() => identity.user?.id, clearAssignedShare)
watch(filePanel, async (panel, _, onCleanup) => {
  busy.value = false
  url.value = ''
  text.value = ''
  error.value = ''
  zoom.value = false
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
async function perform(action?: 'save' | 'share') {
  const p = filePanel.value
  if (!p || busy.value) {
    return
  }
  busy.value = true
  const operation = action || p.action
  try {
    p.check()
    if (operation === 'preview') {
      return p.finish(true)
    }
    if (operation === 'write') {
      if (typeof p.value === 'string') {
        await copyText(p.value)
      } else {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': p.value! })])
      }
    } else if (operation === 'read') {
      const items = navigator.clipboard.read ? await navigator.clipboard.read() : []
      const png = items.find((i) => i.types.includes('image/png'))
      const plain = items.find((i) => i.types.includes('text/plain'))
      const result = { text: plain ? await (await plain.getType('text/plain')).text() : items.length ? '' : await navigator.clipboard.readText(), image: png && await png.getType('image/png') }
      p.check()
      if (filePanel.value === p) {
        p.finish(result)
      }
      return
    } else {
      const file = p.file!
      if (Capacitor.getPlatform() === 'ios' || window.__TBOX_DESKTOP_KEY__) {
        const { exportNativeFile } = await import('./exportNativeFile')
        const done = await exportNativeFile(file, operation)
        if (filePanel.value === p) {
          p.finish(done)
        }
        return
      }
      if (operation === 'share') {
        if (!navigator.canShare?.({ files: [file] })) {
          throw SdkErrorCode.DEVICE_UNSUPPORTED('当前浏览器不支持分享此文件，可使用另存为')
        }
        await navigator.share({ files: [file] })
      } else {
        const picker = (window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> }).showSaveFilePicker
        if (picker) {
          const handle = await picker.call(window, { suggestedName: file.name })
          const stream = await handle.createWritable()
          await stream.write(file)
          await stream.close()
        } else {
          const link = document.createElement('a')
          const href = URL.createObjectURL(file)
          link.href = href
          link.download = file.name
          link.click()
          setTimeout(() => URL.revokeObjectURL(href), 60000)
        }
      }
    }
    if (filePanel.value === p) {
      p.finish(true)
    }
  } catch (cause) {
    if (filePanel.value !== p) {
      return
    }
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      p.finish(false)
    } else {
      error.value = cause instanceof Error ? cause.message : '操作失败'
    }
  } finally {
    if (filePanel.value === p) {
      busy.value = false
    }
  }
}
async function receive(app: string) {
  assignShare(app, identity.user?.id)
  await openApplication({ appId: app, params: { incomingShare: '1' } })
}
let timer: ReturnType<typeof setInterval> | undefined
let reading = false
async function pollNative() {
  if (reading || document.hidden) {
    return
  }
  reading = true
  try {
    const { collectNativeIncoming } = await import('./incomingNative')
    const value = await collectNativeIncoming(!incomingShare.value && !shareAwaitingReceipt())
    if (value) {
      incomingShare.value = value
    }
  } catch { /* Older released shells may not implement receiving. */ } finally {
    reading = false
  }
}
onBeforeUnmount(() => {
  clearInterval(timer)
  window.removeEventListener('focus', pollNative)
})
onMounted(async () => {
  if (window.__TBOX_DESKTOP_KEY__ || Capacitor.getPlatform() === 'ios') {
    void pollNative()
    window.addEventListener('focus', pollNative)
    timer = setInterval(pollNative, 5000)
  }
  const match = /^#receive-share=([a-f0-9-]{36})$/.exec(location.hash)
  if (!('caches' in window) || (!match && !(await caches.has('tbox-incoming-share-v1')))) {
    return
  }
  if (match) {
    history.replaceState(null, '', location.pathname + location.search)
  }
  const cache = await caches.open('tbox-incoming-share-v1')
  const keys = match ? [new URL('/__incoming/' + match[1], location.origin).href] : (await cache.keys()).map((request) => request.url)
  for (const key of keys) {
    const response = await cache.match(key)
    if (!response) {
      continue
    }
    if (Date.now() - Number(response.headers.get('x-received')) > 600000) {
      await cache.delete(key)
      continue
    }
    const id = new URL(key).pathname.split('/').pop()!
    const data = await response.formData()
    incomingShare.value = { id, discard: () => cache.delete(key), text: ['title', 'text', 'url'].map((k) => data.get(k)).filter(Boolean).join('\n'), files: data.getAll('files').filter((f): f is File => f instanceof File) }
    break
  }
})
</script>

<template>
  <Modal
    :open="!!filePanel"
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
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
    <template #footer>
      <button
        v-if="filePanel?.action === 'preview'"
        class="button"
        :disabled="busy"
        @click="perform('save')"
      >另存为</button>
      <button
        v-if="filePanel?.action === 'preview'"
        class="button"
        :disabled="busy"
        @click="perform('share')"
      >分享</button>
      <button
        class="button"
        :disabled="busy"
        @click="perform()"
      >{{ filePanel?.action === 'preview' ? '完成' : '继续' }}</button></template>
  </Modal>
  <Modal
    :open="!!incomingShare"
    title="用哪个应用接收？"
    @close="dismissIncoming"
  >
    <p>{{ incomingShare?.files.map(f => f.name).join('、') || incomingShare?.text.slice(0, 160) }}</p>
    <button
      v-for="m in targets"
      :key="m.release.manifest.id"
      class="button"
      @click="receive(m.release.manifest.id)"
    >{{ m.release.manifest.name }}</button>
    <p v-if="!targets.length">当前应用无法接收这种内容。</p>
  </Modal>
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
</style>
