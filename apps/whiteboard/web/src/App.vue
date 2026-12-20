<script setup lang="ts">
import type { AppClient, ApplicationContext } from '@t-box/app-sdk'
import type { Board } from '@t-box/whiteboard-contracts'
import type { TemplateId } from './diagram/templates'
import type { Fragment } from './drawing/document'
import type { Card } from './storage/workspace'
import { APPLICATION_FILE_MAX_BYTES } from '@t-box/app-sdk'
import { Modal } from '@t-box/ui-kit'
import { boardId, parseBoardParams } from '@t-box/whiteboard-contracts'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import DiagramDialog from './diagram/DiagramDialog.vue'
import { makeTemplate, templateName } from './diagram/templates'
import { block, uuid } from './drawing/document'
import Editor from './Editor.vue'
import Gallery from './Gallery.vue'
import { normalizeImage, unpackSource } from './storage/media'
import { createWorkspace, reason } from './storage/workspace'

const props = defineProps<{ client: AppClient, context: ApplicationContext }>()
const { client, context } = props
const quick = !!context.params.quickAction
const documentWindow = context.params.documentWindow === '1'
const multi = context.capabilities.includes('navigation.openWindow') && !quick
const message = ref('')
const busy = ref('')
const failed = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
function notify(text: string) {
  message.value = text
  clearTimeout(timer)
  timer = setTimeout(() => {
    message.value = ''
  }, 3500)
}
const work = createWorkspace(client, context, notify)
const {
  start,
  active,
  current,
  sources,
  ai,
  library,
  cards,
  loading,
  loadingFailed,
  status,
  prefs,
  conflict,
  localError,
  remoteError,
} = work
const editor = ref<InstanceType<typeof Editor>>()
const diagram = ref<{ mode: 'ai' | 'text' | 'json', initial?: string }>()
const quickInput = ref<{ id: string, text: string }>()
let launch = 0
let disposed = false
let lastNavigation = ''
let routeId: string | undefined = parseBoardParams(context.params).boardId
let stopNavigate: (() => void) | undefined
let stopLifecycle: (() => void) | undefined
function restorePoint(id?: string, title?: string) {
  if (quick || !context.capabilities.includes('navigation.setRestorePoint')) {
    return
  }
  const args = { ...(id && { boardId: id }), ...(documentWindow && { documentWindow: '1' }) }
  void client.navigation.setRestorePoint(args, documentWindow ? title : undefined).catch(() => {})
}
watch(
  () => current.value?.id,
  (id) => {
    if (id) {
      // Newly saved drafts, imports and conflict copies need their own URL.
      if (routeId !== id) {
        route(id)
      } else {
        restorePoint(id, start.value?.title)
      }
      void client.storage.set('last', id).catch(() => {})
    }
  },
)
watch(
  () => [localError.value, work.saving.value, work.sending.size] as const,
  ([error, writes, sync]) => {
    void client.dock.set({ state: error ? 'error' : writes || sync ? 'busy' : undefined }).catch(() => {})
  },
)
function route(id?: string) {
  if (quick) {
    return
  }
  const params: Record<string, string> = documentWindow ? { documentWindow: '1' } : {}
  if (id) {
    params.boardId = id
  }
  lastNavigation = id ?? 'library'
  routeId = id
  // Opening a destination clears the previous window's checkpoint. Publish
  // the new document ID after the host has committed that navigation.
  const session = active.value
  void client.navigation.open(params).catch(() => {
    if (active.value === session) {
      lastNavigation = ''
    }
  }).then(() => {
    if (!disposed && active.value === session && current.value?.id === id) {
      restorePoint(id, start.value?.title)
    }
  })
}
async function finish() {
  await editor.value?.finish()
  const saved = await work.finish()
  if (!saved && !conflict.value) {
    failed.value = localError.value
  }
  return saved
}
async function restored(board: Board) {
  const session = active.value
  if (await work.finish() && !disposed && session === active.value && current.value?.id === board.id) {
    notify('已恢复，原版本仍可在历史中查看')
  }
}
async function run(title: string, task: () => Promise<void>) {
  if (busy.value) {
    return
  }
  busy.value = title
  try {
    await task()
  } catch (e) {
    if (!disposed) {
      failed.value = reason(e, '操作未完成，请检查网络和存储权限后重试。')
    }
  } finally {
    busy.value = ''
  }
}
async function back(navigate = true) {
  if (!(await finish())) {
    return
  }
  if (documentWindow && navigate) {
    await client.navigation.back().catch(() => {})
    return
  }
  const entry = current.value
  if (entry) {
    work.schedule(entry, true)
  }
  launch++
  quickInput.value = undefined
  work.show()
  restorePoint()
  if (navigate) {
    route()
  }
  void work.reload()
}
async function create(key?: TemplateId, text = '') {
  if (!(await finish())) {
    return
  }
  launch++
  const board = work.blank()
  if (key) {
    Object.assign(board, makeTemplate(key, window.innerWidth <= 540), { title: templateName(key) })
  }
  quickInput.value = text ? { id: board.id, text } : undefined
  work.show(board)
}
function generated(f: Fragment, title: string) {
  diagram.value = undefined
  const board = { ...work.blank(), ...f, title }
  work.show(board)
  void work.save(board)
}
async function openId(id: string, navigate = true) {
  if (start.value?.id === id) {
    return
  }
  if (!(await finish())) {
    return
  }
  const ticket = ++launch
  await run('正在打开画板…', async () => {
    const known = work.accounts.value.find((b) => b.id === id)
    const { entry, board, cached } = await library.open(id, known)
    if (entry.deleted) {
      notify('这张画板已在回收站，可先恢复再打开')
      return
    }
    const images = await library.images(board)
    if (disposed || ticket !== launch) {
      return
    }
    quickInput.value = undefined
    work.show(board, entry, images)
    if (cached) {
      notify('账号库暂时无法连接，已打开本机保存的版本。')
    }
    if (navigate) {
      route(id)
    }
  })
}
async function mutate(c: Card, kind: 'pin' | 'trash' | 'rename', title?: string) {
  await run('正在保存…', async () => {
    const { entry, board } = await library.open(c.id, c.account)
    if (title) {
      board.title = title
    }
    const saved = await library.local.write(
      board,
      entry.revision,
      kind === 'pin' ? { pinned: !entry.pinned } : kind === 'trash' ? { deleted: !entry.deleted } : {},
    )
    await work.refreshLocal()
    work.schedule(saved, true)
    if (kind === 'trash') {
      notify(saved.deleted ? '已移到回收站' : '画板已恢复')
    }
  })
}
async function duplicate(doc: Board) {
  await run('正在创建副本…', async () => {
    const { entry, board } = await work.copyBoard(doc)
    work.show(board, entry, await library.images(board))
    route(board.id)
  })
}
async function duplicateCard(c: Card) {
  await run('正在创建副本…', async () => {
    const { board } = await library.open(c.id, c.account)
    await work.copyBoard(board)
    notify('已创建本机副本')
  })
}
async function importFile(file: File) {
  if (!file || !(await finish())) {
    return
  }
  if (/\.json$/i.test(file.name)) {
    if (file.size > 120000) {
      notify('图形规范文件过大')
      return
    }
    diagram.value = { mode: 'json', initial: await file.text() }
    return
  }
  await run('正在导入…', async () => {
    const id = uuid()
    let doc: Board
    let images: Record<string, string>
    if (/\.arkboard$/i.test(file.name)) {
      if (file.size > APPLICATION_FILE_MAX_BYTES) {
        notify('原稿不能超过 10 MB')
        return
      }
      const source = await unpackSource(await file.text())
      images = source.images
      doc = { ...source.board, id }
    } else {
      const { hash, source, w, h } = await normalizeImage(client, file)
      images = { [hash]: source }
      doc = {
        ...work.blank(),
        id,
        title: file.name.replace(/\.[^.]+$/, '').slice(0, 80) || '图片标注',
        blocks: [block('image', 0, 0, w, h, '', { asset: hash })],
      }
    }
    for (const [hash, src] of Object.entries(images)) {
      await library.local.addAsset(hash, src)
    }
    if (disposed) {
      return
    }
    quickInput.value = undefined
    work.show(doc, undefined, images)
    if (await work.save(doc)) {
      notify('已导入，可继续编辑')
    }
  })
}
async function receive() {
  await run('正在接收…', async () => {
    const share = await client.incomingShares.take()
    if (!share) {
      return
    }
    const id = boardId(share.id) ? share.id : uuid()
    const existing = await library.local.entry(id)
    if (!existing) {
      let doc = { ...work.blank(), id, title: '分享的画板' }
      const images: Record<string, string> = {}
      if (share.files.length === 1 && /\.arkboard$/i.test(share.files[0].name)) {
        const source = await unpackSource(await share.files[0].text())
        doc = { ...source.board, id }
        Object.assign(images, source.images)
      } else {
        const text = (share.url || share.text || '').trim()
        if (text) {
          doc.blocks.push(block('note', 0, 0, 300, 204, text))
        }
        for (const file of share.files) {
          const { hash, source, w, h } = await normalizeImage(client, file)
          images[hash] = source
          const scale = Math.min(1, 660 / w, 480 / h)
          doc.blocks.push(
            block('image', doc.blocks.length * 700, 0, w * scale, h * scale, '', { asset: hash }),
          )
        }
      }
      for (const [hash, src] of Object.entries(images)) {
        await library.local.addAsset(hash, src)
      }
      await library.local.write(doc, 0)
    }
    await client.incomingShares.acknowledge(share.id)
    const { entry, board } = await library.open(id)
    work.show(board, entry, await library.images(board))
    route(id)
  })
}
async function navigate(args: Readonly<Record<string, string>>, first = false) {
  const route = parseBoardParams(args)
  routeId = route.boardId
  if (
    lastNavigation &&
    (route.boardId ?? 'library') === lastNavigation &&
    !args.quickAction &&
    !route.start &&
    !args.incomingShare
  ) {
    lastNavigation = ''
    return
  }
  if (args.incomingShare) {
    if (await finish()) {
      await receive()
    }
    return
  }
  if (route.boardId) {
    await openId(route.boardId, false)
    return
  }
  const action = route.start ?? args.quickAction
  if (action === 'continue' || (first && action === 'draw' && prefs.resume && !args.quickInput)) {
    const last = await client.storage.get<string>('last').catch(() => null)
    const cached = last ? await library.local.entry(last).catch(() => undefined) : undefined
    if (cached && !cached.deleted) {
      await openId(cached.id, false)
      return
    }
    await create()
  } else if (action === 'draw' || action === 'flow' || action === 'mind') {
    await create(action === 'draw' ? undefined : action, args.quickInput ?? '')
  } else if (start.value) {
    await back(false)
  }
}
function handleUnload(e: BeforeUnloadEvent) {
  if ((localError.value || work.saving.value) && !quick) {
    e.preventDefault()
    e.returnValue = ''
  }
}
onMounted(() => {
  const ready = work.boot()
  stopNavigate = client.runtime.onNavigate((params) => {
    void navigate(params)
  })
  let live = true
  stopLifecycle = client.lifecycle.subscribe((state) => {
    const visible = state.visibility === 'active'
    const reachable = state.network !== 'offline' && state.network !== 'unreachable'
    work.activity(visible, reachable)
    if (visible && state.network === 'reachable' && !live) {
      void work.resume()
      if (!start.value) {
        void work.refreshCloud()
      }
    }
    live = visible && state.network === 'reachable'
    if (!visible && current.value) {
      work.schedule(current.value, true)
    }
  })
  void ready.then(() => {
    if (!disposed && launch === 0 && !start.value) {
      void navigate(context.params, true)
    }
  })
  window.addEventListener('beforeunload', handleUnload)
})
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
  stopNavigate?.()
  stopLifecycle?.()
  work.dispose()
  window.removeEventListener('beforeunload', handleUnload)
})
defineExpose({ finish })
</script>

<template>
  <main class="workspace">
    <Editor
      v-if="start"
      :key="active"
      ref="editor"
      :initial="start"
      :entry="current"
      :images="sources"
      :client="client"
      :library="library"
      :quick="quick"
      :ai="ai"
      :status="status"
      :initial-text="quickInput?.id === start.id ? quickInput.text : undefined"
      :save-failed="!!(localError || remoteError)"
      @notify="notify"
      @change="work.save($event)"
      @back="back()"
      @new-board="create()"
      @copy="duplicate"
      @check="work.check"
      @media="sources = { ...sources, ...$event }"
      @save="(board, label) => work.save(board, { label }, true)"
      @cloud="work.save($event, { cloud: true }, true)"
      @open-file="importFile"
      @restore="restored"
    />
    <Gallery
      v-else
      :client="client"
      :local="library.local"
      :cards="cards"
      :loading="loading"
      :failed="loadingFailed"
      :cloud="library.cloud"
      :ai="ai"
      :prefs="prefs"
      :mac="work.mac.value || quick"
      :multi="multi"
      :search="(query) => library.catalog(query)"
      @open="openId($event.id)"
      @back="client.navigation.back()"
      @new-board="create"
      @file="importFile"
      @reload="work.reload"
      @notify="notify"
      @settings="
        work
          .preference($event)
          .then(() => notify('偏好已保存'))
          .catch(() => notify('偏好未保存，请重试'))
      "
      @generate="diagram = { mode: ai ? 'ai' : 'text' }"
      @pin="mutate($event, 'pin')"
      @trash="mutate($event, 'trash')"
      @duplicate="duplicateCard"
      @rename="(card, title) => mutate(card, 'rename', title)"
      @another="
        client.navigation
          .openWindow({ boardId: $event.id, documentWindow: '1' }, $event.title)
          .catch(() => notify('当前窗口无法再打开新窗口'))
      "
    />
    <DiagramDialog
      v-if="diagram"
      :client="client"
      :initial="diagram.initial"
      :mode="diagram.mode"
      :ai="ai"
      @check="work.check"
      @insert="generated"
      @close="diagram = undefined"
    />
    <div
      v-if="message"
      class="toast"
      role="status"
    >{{ message }}</div>
    <Modal
      :open="!!busy"
      title="画板"
      busy
      hide-close
    ><div class="working"><span class="spinner" />{{ busy }}</div></Modal>
    <Modal
      :open="!!failed"
      title="操作未完成"
      @close="failed = ''"
    ><p>{{ failed }}</p>
      <template #footer><button class="btn primary" @click="failed = ''">知道了</button></template></Modal>
    <Modal
      :open="!!conflict"
      title="这张画板已在别处更新"
      @close="conflict = ''"
    >
      <p>你的修改没有覆盖其他窗口的版本。可以把当前内容另存为本机副本，再从画板库打开最新版本。</p>
      <template #footer><button class="btn" @click="conflict = ''">留在画板</button><button class="btn primary" @click="run('正在保存副本…', work.recoverCopy)">
        保存副本
      </button></template>
    </Modal>
  </main>
</template>
