<script setup lang="ts">
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{ file: File }>()
GlobalWorkerOptions.workerSrc = workerUrl
const canvas = ref<HTMLCanvasElement>()
const page = ref(1)
const pages = ref(0)
const error = ref('')
const zoom = ref(1)
let pdf: PDFDocumentProxy | undefined
let rendering: RenderTask | undefined
let generation = 0
async function render() {
  const id = ++generation
  rendering?.cancel()
  if (!pdf || !canvas.value) {
    return
  }
  try {
    const p = await pdf.getPage(page.value)
    if (generation !== id) {
      return
    }
    const viewport = p.getViewport({ scale: 1 })
    const scale = Math.min(2, 1400 / Math.max(viewport.width, viewport.height)) * zoom.value
    const view = p.getViewport({ scale })
    canvas.value.width = view.width
    canvas.value.height = view.height
    rendering = p.render({ canvas: canvas.value, viewport: view })
    await rendering.promise
  } catch {
    if (id === generation) {
      error.value = '此页无法预览'
    }
  }
}
watch(() => props.file, async (file, _, cleanup) => {
  let active = true
  let task: ReturnType<typeof getDocument> | undefined
  cleanup(() => {
    active = false
    generation++
    rendering?.cancel()
    void task?.destroy()
  })
  try {
    const data = new Uint8Array(await file.arrayBuffer())
    if (!active) {
      return
    }
    task = getDocument({ data, isEvalSupported: false })
    const doc = await task.promise
    if (!active) {
      return
    }
    pdf = doc
    page.value = 1
    pages.value = doc.numPages
    await render()
  } catch {
    if (active) {
      error.value = '无法打开 PDF，文件可能已加密或损坏'
    }
  }
}, { immediate: true })
watch([page, zoom], render)
onBeforeUnmount(() => {
  generation++
  rendering?.cancel()
})
</script>

<template>
  <div class="pdf-controls">
    <button
      class="button"
      :disabled="page <= 1"
      @click="page--"
    >上一页</button>
    <span>{{ page }} / {{ pages }}</span>
    <button
      class="button"
      :disabled="page >= pages"
      @click="page++"
    >下一页</button>
    <button class="button" @click="zoom = zoom === 1 ? 1.5 : 1">{{ zoom === 1 ? '放大' : '还原' }}</button>
  </div>
  <p v-if="error" role="alert">{{ error }}</p>
  <canvas ref="canvas" :style="{ width: zoom * 100 + '%' }" />
</template>

<style scoped>
.pdf-controls {
  position: sticky;
  top: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  background: white;
}
</style>
