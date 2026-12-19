<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { Folder, Note, Saved } from '@t-box/notes-contracts'
import { focusCommandInput } from '@t-box/app-web-sdk'
import { AppIcon, Modal } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import ContentSkeleton from '@t-box/ui-kit/ContentSkeleton.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { enterMobilePage } from '@t-box/ui-kit/mobileNavigation'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Editor from './Editor.vue'
import LibraryNav from './LibraryNav.vue'
import { notebook } from './store'

const props = defineProps<{ client: AppClient, subject: string, params: Record<string, string> }>()
const documentWindow = props.params.documentWindow === '1'
const store = notebook(props.client, props.subject, documentWindow)
const { records, dirty, errors, loading, loadError } = store
watch(() => errors.size || loadError.value ? 'error' : loading.value || dirty.size || store.saving.size ? 'busy' : undefined, (state) => {
  void props.client.dock.set({ state }).catch(() => {})
}, { immediate: true })
const folder = ref('all')
const selected = ref('')
watch(selected, (noteId) => {
  const params = noteId ? { noteId, ...(documentWindow && { documentWindow: '1' }) } : {}
  const title = documentWindow && noteId ? records.get(noteId)?.item.title.slice(0, 120).replace(/[\r\n\t]/g, ' ') || '无标题备忘录' : undefined
  void props.client.navigation.setRestorePoint(params, title).catch(() => {})
})
const query = ref('')
const mobilePage = ref<'list' | 'edit'>('list')
const railHidden = ref(false)
const drawerOpen = ref(false)
const phone = window.matchMedia('(max-width: 700px)')
function toggleLibrary() {
  if (phone.matches) {
    drawerOpen.value = true
  } else {
    railHidden.value = !railHidden.value
  }
}
function closeDrawer() {
  drawerOpen.value = false
}

const searchBox = ref<HTMLElement>()
const root = ref<HTMLElement>()
const editor = ref<InstanceType<typeof Editor>>()
const canOpenWindow = ref(false)
const windowError = ref('')
const listPanel = ref<HTMLElement>()
watch(mobilePage, (page) => {
  const forward = page === 'edit'
  enterMobilePage(forward ? editor.value?.$el : listPanel.value, forward, 700)
}, { flush: 'post' })
const dialog = ref<'' | 'folder' | 'move'>('')
const purgeTarget = ref<{ id: string, revision: number, title: string, key: string }>()
const purgeError = ref('')
const folderName = ref('')
const folderError = ref('')
const folders = computed(() => [...records.values()].map((r) => r.item).filter((i): i is Folder => i.kind === 'folder').sort((a, b) => a.title.localeCompare(b.title)))
const notes = computed(() => [...records.values()].filter((r): r is Saved & { item: Note } => r.item.kind === 'note'))
const folderTitle = computed(() => folder.value === 'all' ? '全部备忘录' : folder.value === 'trash' ? '最近删除' : folders.value.find((f) => f.id === folder.value)?.title || '文件夹')
function inFolder(n: Note, id: string) {
  return id === 'trash' ? n.deleted : !n.deleted && (id === 'all' || n.folder === id)
}
function count(id: string) {
  return notes.value.filter((r) => inFolder(r.item, id)).length
}
const visible = computed(() => notes.value.filter((r) => inFolder(r.item, folder.value) &&
  (!query.value.trim() || [r.item.title, ...r.item.blocks.map((b) => b.text)].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()))).sort((a, b) => b.updated.localeCompare(a.updated)))
const groups = computed(() => [
  { title: '置顶', rows: visible.value.filter((r) => r.item.pinned && !r.item.deleted) },
  { title: '备忘录', rows: visible.value.filter((r) => !r.item.pinned || r.item.deleted) },
])
const active = computed(() => notes.value.find((r) => r.item.id === selected.value) ?? groups.value.find((g) => g.rows.length)?.rows[0])
function chooseFolder(id: string) {
  store.flushAll()
  closeDrawer()
  folder.value = id
  mobilePage.value = 'list'
  selected.value = ''
  query.value = ''
}
function open(id: string, focus = true) {
  selected.value = id
  mobilePage.value = 'edit'
  if (focus) {
    nextTick(() => editor.value?.start())
  }
}
function selectNote(id: string) {
  open(id)
  void props.client.navigation.open({ noteId: id, ...(documentWindow && { documentWindow: '1' }) }).catch(() => {})
}
async function openNoteWindow() {
  const note = active.value?.item
  if (!note || dirty.has(note.id)) {
    return
  }
  windowError.value = ''
  try {
    await props.client.navigation.openWindow({ noteId: note.id, documentWindow: '1' }, note.title.slice(0, 120) || '无标题备忘录')
  } catch (cause) {
    windowError.value = cause instanceof Error ? cause.message : '无法打开新窗口'
  }
}
function create() {
  if (loading.value) {
    return
  }
  if (folder.value === 'trash') {
    chooseFolder('all')
  }
  query.value = ''
  const n: Note = { kind: 'note', id: crypto.randomUUID(), title: '', folder: folder.value === 'all' ? '' : folder.value, pinned: false, deleted: false, blocks: [{ id: crypto.randomUUID(), kind: 'paragraph', text: '', checked: false }] }
  if (props.params.quickAction === 'create') {
    // An untouched prefill stays local until the user chooses Done or starts editing.
    const text = props.params.quickInput?.trim()
    if (text) {
      if (text.length <= 300) {
        n.title = text
      } else {
        n.blocks[0]!.text = text
      }
    }
    records.set(n.id, { item: n, revision: 0, updated: new Date().toISOString() })
  } else {
    store.edit(n)
  }
  open(n.id)
}
function civilDate(value: string) {
  const date = new Date(value)
  const today = new Date()
  return date.toDateString() === today.toDateString() ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}
function summary(n: Note) {
  return n.blocks.find((b) => b.text.trim())?.text || (n.blocks.some((b) => b.kind === 'image') ? '图片' : '空白笔记')
}
function newFolder() {
  folderName.value = ''
  folderError.value = ''
  dialog.value = 'folder'
}
async function addFolder() {
  const title = folderName.value.trim()
  if (!title || folders.value.some((f) => f.title === title)) {
    folderError.value = '请输入一个尚未使用的文件夹名称'
    return
  }
  const f: Folder = { id: crypto.randomUUID(), kind: 'folder', title }
  store.edit(f)
  await store.flush(f.id)
  if (!errors.has(f.id)) {
    dialog.value = ''
    chooseFolder(f.id)
  } else {
    dialog.value = ''
  }
}
function move(to: string) {
  if (!active.value) {
    return
  }
  const n = { ...active.value.item, folder: to }
  store.edit(n)
  dialog.value = ''
  chooseFolder(to || 'all')
  open(n.id, false)
}
function confirmPurge() {
  const note = active.value
  if (note?.item.deleted) {
    purgeError.value = ''
    purgeTarget.value = { id: note.item.id, revision: note.revision, title: note.item.title || '无标题备忘录', key: crypto.randomUUID() }
  }
}
async function purge() {
  const target = purgeTarget.value
  if (!target) {
    return
  }
  try {
    if (await store.purge(target.id, target.revision, target.key)) {
      back()
      purgeTarget.value = undefined
    }
  } catch (error) {
    purgeError.value = error instanceof Error ? error.message : '删除失败，请重试'
  }
}
function trash() {
  if (!active.value) {
    return
  }
  const item = active.value.item
  store.edit({ ...item, deleted: !item.deleted })
  void store.flush(item.id)
  selected.value = ''
  mobilePage.value = 'list'
}
async function finishQuickNote() {
  const id = selected.value
  const note = active.value
  if (note && note.item.id === id && note.revision === 0 && !dirty.has(id) && (note.item.title.trim() || note.item.blocks.some((block) => block.text.trim()))) {
    store.edit(note.item)
  }
  if (dirty.has(id)) {
    await store.flush(id)
  }
  if (!dirty.has(id) && !store.saving.has(id)) {
    await props.client.navigation.back().catch(() => {})
  }
}
function back() {
  if (props.params.quickAction === 'create') {
    void finishQuickNote()
    return
  }
  store.flushAll()
  mobilePage.value = 'list'
  selected.value = ''
  void props.client.navigation.open(documentWindow ? { documentWindow: '1' } : {}).catch(() => {})
}
function viewport() {
  const height = (window.visualViewport?.height ?? innerHeight) + 'px'
  root.value?.style.setProperty('--visible-height', height)
  if (root.value) {
    root.value.style.height = height
  }
}
function searchNotes() {
  mobilePage.value = 'list'
  nextTick(() => focusCommandInput(searchBox.value?.querySelector('input')))
}
const commands = props.client.commands.register([
  { id: 'new', title: '新建备忘录', shortcut: 'Mod+Enter', run: create },
  { id: 'search', title: '搜索备忘录', shortcut: 'Mod+/', run: searchNotes },
  { id: 'save', title: '保存备忘录', shortcut: 'Mod+S', run: () => {
    store.flushAll()
  } },
]).catch(() => undefined)
function guard(e: BeforeUnloadEvent) {
  if (dirty.size) {
    e.preventDefault()
    e.returnValue = ''
  }
}
async function receiveShare() {
  const share = await props.client.incomingShares.take()
  if (!share) {
    return
  }
  const blocks: Note['blocks'] = [{ id: crypto.randomUUID(), kind: 'paragraph', text: share.url ?? share.text, checked: false }]
  for (const file of share.files) {
    blocks.push({ id: crypto.randomUUID(), kind: 'image', text: '', checked: false, src: await props.client.images.dataUrl(file, { maxWidth: 1280, maxHeight: 1280, quality: 0.72 }) })
  }
  const note: Note = { id: share.id, kind: 'note', title: '', folder: '', pinned: false, deleted: false, blocks }
  if (!records.has(note.id)) {
    await store.edit(note)
  }
  await props.client.incomingShares.acknowledge(share.id)
  open(note.id)
}
let stopLifecycle: (() => void) | undefined
let stopNavigate: (() => void) | undefined
let route = props.params
function applyRoute(params: Record<string, string>) {
  if (route.noteId && !params.noteId && !params.incomingShare) {
    selected.value = ''
    mobilePage.value = 'list'
  }
  route = params
  if (params.noteId) {
    if (notes.value.some((record) => record.item.id === params.noteId)) {
      open(params.noteId, false)
    } else if (!loading.value && !loadError.value) {
      selected.value = ''
      mobilePage.value = 'list'
      windowError.value = '该备忘录已删除或无法访问，请重新选择。'
      void props.client.navigation.setRestorePoint(null).catch(() => {})
    }
  }
  if (params.incomingShare !== '1') {
    return
  }
  void receiveShare().catch((cause) => {
    if (cause?.code !== 'CAPABILITY_UNAVAILABLE') {
      loadError.value = cause instanceof Error ? cause.message : '分享导入失败'
    }
  })
}
onMounted(() => {
  phone.addEventListener('change', closeDrawer)
  void store.load().then(() => {
    if (route.quickAction === 'create' && !loadError.value) {
      create()
    } else {
      applyRoute(route)
    }
  })
  stopNavigate = props.client.runtime.onNavigate(applyRoute)
  void props.client.runtime.supports('navigation.openWindow').then((supported) => {
    canOpenWindow.value = supported
  }).catch(() => {})
  stopLifecycle = props.client.lifecycle.subscribe((state) => {
    if (state.visibility !== 'active' || state.network === 'reachable') {
      store.flushAll()
    }
  })
  viewport()
  window.visualViewport?.addEventListener('resize', viewport)
  window.addEventListener('beforeunload', guard)
  window.addEventListener('pagehide', store.flushAll)
})
onBeforeUnmount(() => {
  stopNavigate?.()
  stopLifecycle?.()
  phone.removeEventListener('change', closeDrawer)
  store.flushAll()
  window.visualViewport?.removeEventListener('resize', viewport)
  void commands.then((group) => group?.dispose()).catch(() => {})
  window.removeEventListener('beforeunload', guard)
  window.removeEventListener('pagehide', store.flushAll)
})
</script>

<template>
  <main
    ref="root"
    class="notebook"
    :class="['show-' + mobilePage, { collapsed: railHidden }]"
  >
    <aside class="rail">
      <ApplicationHeader
        application-root
        title="备忘录"
        back-label="OS"
        @back="client.navigation.back()"
      />
      <LibraryNav
        :folders="folders"
        :folder="folder"
        :count="count"
        :unavailable="loading || !!loadError"
        @select="chooseFolder"
        @create="newFolder"
      />
    </aside>
    <Modal
      :open="drawerOpen"
      title="资料库"
      class="library-drawer"
      @close="closeDrawer"
    >
      <LibraryNav
        :folders="folders"
        :folder="folder"
        :count="count"
        :unavailable="loading || !!loadError"
        @select="chooseFolder"
        @create="newFolder"
      />
      <button class="exit-library" @click="client.navigation.back()"><AppIcon name="left" :size="15" />返回桌面</button>
    </Modal>
    <section ref="listPanel" class="library">
      <header class="listhead">
        <button
          class="folders-toggle"
          aria-label="展开或收起资料库"
          @click="toggleLibrary"
        ><AppIcon name="sidebar" :size="16" /></button>
        <h2>{{ folderTitle }}</h2>
        <button
          class="compose"
          aria-label="新建备忘录"
          :disabled="loading"
          @click="create"
        ><AppIcon name="edit" :size="19" /></button>
      </header>
      <label ref="searchBox" class="search"><AppIcon name="search" :size="15" /><FormControl
        v-model="query"
        flat
        type="search"
        aria-label="搜索备忘录"
        placeholder="搜索备忘录"
        @update:model-value="selected = ''"
      /></label>
      <ContentSkeleton v-if="loading" label="正在读取笔记" />
      <div
        v-else-if="loadError"
        class="hint"
        role="alert"
      >{{ loadError }} <button @click="store.load">重新读取</button></div>
      <div v-else-if="!visible.length" class="hint"><p>{{ query ? '没有匹配的笔记' : folder === 'trash' ? '最近删除为空' : '这里还没有笔记' }}</p><button v-if="query" @click="query = ''">清除搜索</button><button v-else-if="folder !== 'trash'" @click="create">写第一条</button></div>
      <template v-for="g in groups" :key="g.title">
        <template v-if="g.rows.length">
          <h3 class="group-label">{{ g.title }}</h3>
          <button
            v-for="r in g.rows"
            :key="r.item.id"
            class="note-row"
            :class="{ selected: active?.item.id === r.item.id }"
            @click="selectNote(r.item.id)"
          >
            <span><b>{{ r.item.title || '新备忘录' }}</b><small>{{ civilDate(r.updated) }}</small></span>
            <span class="excerpt">{{ summary(r.item) }}</span>
          </button>
        </template>
      </template>
    </section>
    <Editor
      v-if="active"
      :key="active.item.id"
      ref="editor"
      :client="client"
      :quick="params.quickAction === 'create'"
      :note="active.item"
      :updated="active.updated"
      :status="errors.has(active.item.id) ? '未保存' : dirty.has(active.item.id) ? '保存中…' : active.revision === 0 ? '未保存' : '已保存'"
      :purge-disabled="dirty.has(active.item.id) || loading || store.saving.has(active.item.id)"
      :can-open-window="canOpenWindow"
      :open-window-disabled="dirty.has(active.item.id)"
      @change="n => { selected = n.id; store.edit(n) }"
      @back="back"
      @move="dialog = 'move'"
      @remove="trash"
      @purge="confirmPurge"
      @open-window="openNoteWindow"
    />
    <section v-else class="blank"><AppIcon name="file" :size="30" /><p>{{ loading ? '备忘录' : '选择或新建一条备忘录' }}</p></section>
    <div
      v-if="windowError"
      class="errors"
      role="alert"
    >{{ windowError }} <button @click="windowError = ''">关闭</button></div>
    <div
      v-if="errors.size"
      class="errors"
      role="alert"
    >
      <div v-for="[id, msg] in errors" :key="id">{{ records.get(id)?.item.title || '新备忘录' }} · {{ msg }}
        <button @click="store.flush(id)">重试</button><button v-if="records.get(id)?.item.kind === 'note'" @click="store.keepCopy(id)">保存为副本</button>
      </div>
    </div>
    <Modal
      :open="!!purgeTarget"
      title="永久删除这条备忘录？"
      :busy="store.purging.value"
      @close="purgeTarget = undefined"
    >
      <p>「{{ purgeTarget?.title }}」的正文、清单和图片都会删除，删除后无法恢复。</p>
      <p v-if="purgeError" role="alert">{{ purgeError }}</p>
      <template #footer>
        <button :disabled="store.purging.value" @click="purgeTarget = undefined">取消</button>
        <button v-if="purgeError" @click="purgeTarget = undefined; store.load()">重新读取</button>
        <button
          class="danger-text"
          :disabled="store.purging.value"
          @click="purge"
        >{{ store.purging.value ? '正在删除…' : '永久删除' }}</button>
      </template>
    </Modal>
    <Modal
      :open="!!dialog"
      :title="dialog === 'move' ? '移到文件夹' : '新建文件夹'"
      @close="dialog = ''"
    >
      <form v-if="dialog === 'folder'" @submit.prevent="addFolder"><label>文件夹名称<FormControl v-model="folderName" maxlength="60" /></label><p v-if="folderError">{{ folderError }}</p><button class="confirm">创建</button></form>
      <div v-else class="move-list"><button @click="move('')">全部备忘录（不归档）</button><button
        v-for="f in folders"
        :key="f.id"
        @click="move(f.id)"
      >{{ f.title }}</button></div>
    </Modal>
  </main>
</template>
