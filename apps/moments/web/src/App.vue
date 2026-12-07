<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type {
  Content,
  Item,
  Note,
  Saved,
  SharedPage,
} from '@t-box/moments-contracts'
import { MomentsError, validateItem } from '@t-box/moments-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import ContentSkeleton from '@t-box/ui-kit/ContentSkeleton.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { enterMobilePage } from '@t-box/ui-kit/mobileNavigation'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { displayDate } from './date'
import { noteDraft } from './draft'
import Editor from './Editor.vue'
import EmptyState from './EmptyState.vue'
import { poster } from './images'
import NoteView from './NoteView.vue'
import { openBox, seal } from './privacy'
import SharedReader from './SharedReader.vue'

const { client, subject } = defineProps<{
  client: AppClient
  subject: string
}>()
const draftStore = noteDraft(subject)
const restoring = ref<Item>()
const rows = shallowRef<Saved[]>([])
const busy = ref(false)
const loading = ref(true)
const error = ref('')
const notice = ref('')
const tab = ref<'note' | 'story'>('note')
const selected = ref('')
const search = ref('')
const unlocked = ref<Record<string, { content: Content, password: string }>>({})
function body(r?: Saved) {
  if (r) {
    return r.item.locked ? unlocked.value[r.item.id]?.content : r.item.content
  }
}
function name(r: Saved) {
  const c = body(r)
  return c?.kind === 'story'
    ? c.title
    : c?.kind === 'note'
      ? c.first.text.trim().split('\n')[0]?.slice(0, 80) || '照片片段'
      : r.item.kind === 'note'
        ? '已加密片段'
        : '已加密故事'
}
const rowsById = computed(() => new Map(rows.value.map((r) => [r.item.id, r])))
function thumbnail(r: Saved) {
  const c = body(r)
  if (c?.kind === 'note') {
    return c.first.photos[0]
  }
  if (c?.kind === 'story') {
    for (const id of c.entries) {
      const child = rowsById.value.get(id)?.item
      if (child && !child.locked && child.content.kind === 'note' && child.content.first.photos[0]) {
        return child.content.first.photos[0]
      }
    }
  }
}
function date(r: Saved) {
  const c = body(r)
  return c?.kind === 'note' ? c.first.date : ''
}
const notes = computed(() =>
  rows.value
    .filter((r) => r.item.kind === 'note')
    .sort(
      (a, b) =>
        date(b).localeCompare(date(a)) || a.item.id.localeCompare(b.item.id),
    ),
)
const choices = computed(() =>
  notes.value.map((r) => ({ row: r, label: name(r) })),
)
const visible = computed(() =>
  (tab.value === 'note'
    ? notes.value
    : rows.value.filter((r) => r.item.kind === 'story')
  ).filter((r) => {
    const q = search.value.trim().toLowerCase()
    const c = body(r)
    if (!q) {
      return true
    }
    if (!c) {
      return false
    }
    return (
      c.kind === 'story'
        ? c.title
        : [c.person, c.place, c.first.text, ...c.later.map((p) => p.text)].join(
            ' ',
          )
    )
      .toLowerCase()
      .includes(q)
  }),
)
const row = computed(() => visible.value.find((r) => r.item.id === selected.value) ?? visible.value[0])
const hasDetail = computed(() => !!selected.value && selected.value === row.value?.item.id)
function caption(r: Saved) {
  const c = body(r)
  if (c?.kind === 'story') {
    return `${c.entries.length} 个片段`
  }
  if (c?.kind === 'note' && c.later.length) {
    return `有 ${c.later.length} 条后来`
  }
  return ''
}
function entryMeta(r: Saved) {
  const content = body(r)
  return [content?.kind === 'note' && content.place, caption(r)].filter(Boolean).join(' · ')
}
const shareMode = ref<'code' | 'image'>('code')
const content = computed(() => body(row.value))
const children = computed(() => {
  const c = content.value
  return c?.kind === 'story'
    ? notes.value
        .filter((r) => c.entries.includes(r.item.id))
        .sort(
          (a, b) =>
            (date(a) || '9999').localeCompare(date(b) || '9999') ||
            a.item.id.localeCompare(b.item.id),
        )
    : []
})
const editor = ref<{
  id: string
  mode: 'note' | 'story' | 'later'
  value: Content
  locked: boolean
  revision: number
}>()
const dialog = ref<'' | 'unlock' | 'share' | 'reader'>('')
const password = ref('')
const target = ref('')
const code = ref('')
const url = ref('')
const imageFile = shallowRef<File>()
const nativeShare = computed(
  () => !!imageFile.value,
)
async function sendImage() {
  try {
    if (imageFile.value) {
      await client.files.share(imageFile.value)
    }
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'AbortError')) {
      fail(e)
    }
  }
}
const expires = ref('')
const shareLink = computed(
  () =>
    (import.meta.env.VITE_MOMENTS_SHARE_ORIGIN || 'https://tboxos.cn').replace(
      /\/+$/,
      '',
    ) +
    '/#moment-share=' +
    code.value,
)
const shareNotes = computed(() => {
  if (row.value?.item.locked) {
    return []
  }
  const list =
    content.value?.kind === 'story'
      ? children.value
      : row.value
        ? [row.value]
        : []
  return list.flatMap((r) =>
    !r.item.locked && r.item.content.kind === 'note' ? [r.item.content] : [],
  )
})
async function load() {
  loading.value = true
  error.value = ''
  try {
    const found: Saved[] = []
    let cursor: string | null = null
    let version: number | undefined
    do {
      const page: { rows: Saved[], next: string | null, version: number } =
        await client.api.invoke('list', { cursor, version })
      found.push(...page.rows)
      cursor = page.next
      version = page.version
    } while (cursor)
    rows.value = found
    unlocked.value = {}
  } catch (e) {
    fail(e)
  } finally {
    loading.value = false
  }
}
function fail(e: unknown) {
  error.value = e instanceof Error ? e.message : '操作未完成，请重试'
}
let pendingSave: { signature: string, item: Item, key: string } | undefined
const layoutPanel = ref<HTMLElement>()
const listPanel = ref<HTMLElement>()
const readingPanel = ref<HTMLElement>()
const editorView = ref<InstanceType<typeof Editor>>()
watch([hasDetail, tab], ([open, section], [, previousSection]) => {
  if (section !== previousSection) {
    enterMobilePage(layoutPanel.value, section === 'story', 760)
  } else {
    enterMobilePage(open ? readingPanel.value : listPanel.value, open, 760)
  }
}, { flush: 'post' })
async function dismissEditor() {
  const dialogElement = editorView.value?.$el
  const session = editor.value
  if (dialogElement instanceof HTMLDialogElement && dialogElement.animate &&
    window.matchMedia('(max-width: 760px) and (prefers-reduced-motion: no-preference)').matches) {
    if (dialogElement.inert) {
      return
    }
    dialogElement.inert = true
    const animation = dialogElement.animate([
      { transform: 'none', opacity: 1 },
      { transform: 'translateX(12%)', opacity: 0 },
    ], { duration: 145, easing: 'ease-in', fill: 'forwards' })
    await animation.finished.catch(() => {})
  }
  if (editor.value === session) {
    close()
  }
}
function close() {
  pendingSave = undefined
  restoring.value = undefined
  dialog.value = ''
  editor.value = undefined
  password.value = ''
  code.value = ''
  error.value = ''
  if (url.value) {
    URL.revokeObjectURL(url.value)
  }
  url.value = ''
  imageFile.value = undefined
}
function lockAll() {
  unlocked.value = {}
  close()
}
function switchTab(t: 'note' | 'story') {
  close()
  tab.value = t
  selected.value = ''
  search.value = ''
}
function select(r: Saved) {
  close()
  notice.value = ''
  selected.value = r.item.id
  if (r.item.locked && !body(r)) {
    askUnlock(r)
  }
}
function askUnlock(r: Saved) {
  target.value = r.item.id
  password.value = ''
  dialog.value = 'unlock'
}
let privacyGeneration = 0
async function unlock() {
  const r = restoring.value
    ? { item: restoring.value, revision: 0 }
    : rows.value.find((x) => x.item.id === target.value)
  if (!r?.item.locked) {
    return
  }
  const epoch = privacyGeneration
  const pass = password.value
  busy.value = true
  error.value = ''
  try {
    const c = await openBox(r.item.id, r.item.box, pass)
    if (epoch !== privacyGeneration) {
      return
    }
    const resume = !!restoring.value
    close()
    unlocked.value[r.item.id] = { content: c, password: pass }
    if (resume) {
      editor.value = {
        id: r.item.id,
        mode: 'note',
        locked: true,
        revision: 0,
        value: c,
      }
    }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
function edit(mode: 'note' | 'story' | 'later', r?: Saved) {
  close()
  if (!r && mode === 'note') {
    const pending = draftStore.read()
    if (pending && !rows.value.some((s) => s.item.id === pending.id)) {
      if (pending.locked) {
        restoring.value = pending
        askUnlock({ item: pending, revision: 0 })
        return
      }
      editor.value = {
        id: pending.id,
        mode,
        revision: 0,
        locked: false,
        value: pending.content,
      }
      return
    }
  }
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10)
  const value =
    body(r) ??
    (mode === 'story'
      ? { kind: 'story', title: '', entries: [] }
      : {
          kind: 'note',
          person: '',
          place: '',
          first: { date: today, text: '', photos: [] },
          later: [],
        })
  editor.value = {
    mode,
    id: r?.item.id ?? crypto.randomUUID(),
    revision: r?.revision ?? 0,
    locked: r?.item.locked ?? false,
    value,
  }
}
function discardDraft() {
  draftStore.remove()
  void dismissEditor()
}
function remember(value: Note, locked: boolean, phrase: string) {
  if (editor.value) {
    draftStore.update(
      editor.value.id,
      value,
      locked,
      phrase || unlocked.value[editor.value.id]?.password || '',
      (msg) => {
        error.value = msg
      },
    )
  }
}
async function save(c: Content, locked: boolean, pass: string) {
  const e = editor.value
  if (!e || busy.value) {
    return
  }
  const epoch = privacyGeneration
  busy.value = true
  error.value = ''
  try {
    const plain = { id: e.id, kind: c.kind, locked: false as const, content: c }
    validateItem(plain)
    const phrase = pass || unlocked.value[e.id]?.password || ''
    if (locked && !phrase) {
      throw MomentsError.MOMENTS_LOCKED()
    }
    const signature = JSON.stringify([plain, e.revision, locked, phrase])
    if (pendingSave?.signature !== signature) {
      const item: Item = locked
        ? {
            id: e.id,
            kind: c.kind,
            locked: true,
            box: await seal(e.id, c, phrase),
          }
        : JSON.parse(JSON.stringify(plain))
      validateItem(item)
      pendingSave = { signature, item, key: crypto.randomUUID() }
    }
    const { item, key } = pendingSave
    const { revision } = await client.api.invoke<{ revision: number }>(
      'save',
      { item, revision: e.revision },
      { idempotencyKey: key },
    )
    rows.value = [
      ...rows.value.filter((x) => x.item.id !== e.id),
      { item, revision },
    ]
    if (!e.revision && e.mode === 'note') {
      draftStore.remove()
    }
    delete unlocked.value[e.id]
    if (epoch !== privacyGeneration) {
      return
    }
    search.value = ''
    selected.value = e.id
    tab.value = c.kind
    notice.value = locked ? '已加密保存' : '已保存'
    await dismissEditor()
  } catch (ex) {
    fail(ex)
  } finally {
    busy.value = false
  }
}
function showReader() {
  close()
  dialog.value = 'reader'
}
function readCode(code: string, index: number) {
  return client.api.invoke<SharedPage>('read', { code, index })
}
function showShare() {
  close()
  shareMode.value = 'code'
  notice.value = ''
  dialog.value = 'share'
}
async function share(action: 'image' | 'code' | 'revoke') {
  if (!row.value || busy.value) {
    return
  }
  const epoch = privacyGeneration
  busy.value = true
  error.value = ''
  try {
    if (action === 'image') {
      const blob = await poster(
        content.value?.kind === 'story' ? content.value.title : '生活片段',
        shareNotes.value,
      )
      if (epoch !== privacyGeneration) {
        return
      }
      if (url.value) {
        URL.revokeObjectURL(url.value)
      }
      imageFile.value = new File([blob], '片刻.png', { type: 'image/png' })
      url.value = URL.createObjectURL(blob)
    } else if (action === 'code') {
      const result = await client.api.invoke<{ expires: string, code: string }>(
        'share',
        { id: row.value.item.id, revision: row.value.revision },
        { idempotencyKey: crypto.randomUUID() },
      )
      if (epoch !== privacyGeneration) {
        return
      }
      code.value = result.code
      expires.value = new Date(result.expires).toLocaleDateString()
    } else {
      await client.api.invoke(
        'revoke',
        { id: row.value.item.id },
        { idempotencyKey: crypto.randomUUID() },
      )
      code.value = ''
      notice.value = '分享码已撤销'
      close()
    }
  } catch (e) {
    fail(e)
  } finally {
    busy.value = false
  }
}
async function copy(onlyCode = false) {
  try {
    if (!await client.clipboard.write(onlyCode ? code.value : shareLink.value)) {
      return
    }
    notice.value = onlyCode ? '分享码已复制' : '链接已复制'
  } catch {
    notice.value = '请长按或选中链接复制'
  }
}
function visibility() {
  if (document.hidden) {
    privacyGeneration++
    if (Object.keys(unlocked.value).length || dialog.value === 'unlock') {
      lockAll()
    }
  }
}
onMounted(() => {
  void load()
  document.addEventListener('visibilitychange', visibility)
})
onBeforeUnmount(() => {
  privacyGeneration++
  lockAll()
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<template>
  <main class="moments" :class="{ 'detail-open': hasDetail }">
    <div class="topbar">
      <ApplicationHeader
        application-root
        title="片刻"
        back-label="OS"
        @back="client.navigation.back()"
      />
      <nav class="tabs" aria-label="片刻导航">
        <button :aria-current="tab === 'note' ? 'page' : undefined" @click="switchTab('note')">片段</button>
        <button :aria-current="tab === 'story' ? 'page' : undefined" @click="switchTab('story')">故事</button>
      </nav>
      <button class="quiet read-code" @click="showReader">查看分享码</button>
    </div>
    <div
      ref="layoutPanel"
      class="layout"
      :class="{ 'has-detail': hasDetail, 'is-empty': !visible.length }"
    >
      <aside ref="listPanel" class="library">
        <div class="library-tools">
          <h2>{{ tab === 'note' ? '我的片段' : '我的故事' }}<small v-if="visible.length" class="collection-count">{{ visible.length }}</small></h2>
          <button
            v-if="visible.length || search"
            class="primary"
            @click="edit(tab)"
          >
            {{ tab === 'note' ? '＋ 记一笔' : '＋ 新故事' }}
          </button>
        </div>
        <FormControl
          v-if="rows.length || search"
          v-model="search"
          type="search"
          aria-label="搜索"
          placeholder="搜索文字、人物或地点"
          @update:model-value="selected = ''"
        />
        <ContentSkeleton v-if="loading" label="正在读取片段" />
        <p v-if="error && !editor && !dialog" role="alert">
          {{ error }}
          <button @click="load">重新读取</button>
        </p>
        <button
          v-for="r in visible"
          :key="r.item.id"
          class="list-row"
          :class="{ current: row?.item.id === r.item.id }"
          @click="select(r)"
        >
          <time
            v-if="date(r)"
            class="date-stamp"
            :datetime="date(r)"
            :aria-label="displayDate(date(r))"
          >
            <span>{{ Number(date(r).slice(5, 7)) }}月</span><b>{{ date(r).slice(8, 10) }}</b>
          </time>
          <span v-else class="date-stamp stamp-symbol"><AppIcon :name="r.item.locked ? 'lock' : 'file'" :size="18" /></span>
          <img
            v-if="thumbnail(r)"
            :src="thumbnail(r)"
            alt=""
            class="list-photo"
          >
          <small class="row-date">{{ displayDate(date(r)) || (r.item.locked ? '需口令' : '故事') }}
            <span>{{ caption(r) }}</span>
          </small>
          <span class="excerpt">{{ name(r) }}</span>
          <span v-if="entryMeta(r)" class="entry-meta">{{ entryMeta(r) }}</span>
        </button>
        <button
          v-if="visible.length && tab === 'note'"
          class="shuffle quiet"
          @click="select(visible[Math.floor(Math.random() * visible.length)]!)"
        >随意翻翻</button>
      </aside>
      <section
        v-if="row"
        ref="readingPanel"
        class="reading"
      >
        <div class="reading-tools">
          <button class="back quiet" @click="selected = ''">‹ {{ tab === 'note' ? '片段' : '故事' }}</button>
          <span class="desktop-label">{{ tab === 'note' ? '片段详情' : '故事详情' }}</span>
          <div v-if="content" class="actions">
            <button class="quiet" @click="edit(content.kind, row)">{{ content.kind === 'story' ? '整理故事' : '编辑' }}</button>
            <button
              v-if="!row.item.locked"
              class="quiet"
              @click="showShare"
            >分享</button>
            <button
              v-else
              class="quiet"
              @click="lockAll"
            >重新锁定</button>
          </div>
        </div>
        <template v-if="content?.kind === 'note'">
          <NoteView :note="content" />
          <p v-if="content.person || content.place" class="meta">{{ [content.person, content.place].filter(Boolean).join(' · ') }}</p>
          <button class="outline" @click="edit('later', row)">＋ 补个后来</button>
        </template>
        <template v-else-if="content?.kind === 'story'">
          <h2 class="story-title">{{ content.title }}</h2>
          <EmptyState
            v-if="!children.length"
            scene="story"
            title="这个故事还没有片段"
            description="选几条相关的片段，把它们放进这个故事。"
            action="加入片段"
            @activate="edit('story', row)"
          />
          <div
            v-for="child in children"
            :key="child.item.id"
            class="story-entry"
          >
            <NoteView v-if="body(child)?.kind === 'note'" :note="body(child) as Note" />
            <button v-else @click="askUnlock(child)">已加密片段 · 解锁</button>
            <button v-if="child.item.locked && body(child)" @click="lockAll">重新锁定片段</button>
          </div>
        </template>
        <button
          v-else
          class="outline"
          @click="askUnlock(row)"
        >{{ name(row) }} · 解锁</button>
      </section>
      <EmptyState
        v-else-if="!loading && !error"
        :scene="search.trim() ? 'search' : tab"
        :title="search.trim() ? '没找到「' + search.trim() + '」' : tab === 'note' ? '还没有片段' : '还没有故事'"
        :description="search.trim() ? '试试其他文字、人物或地点。' : tab === 'note' ? '今天有什么想留下的？一句话就可以。' : '把不同日子里的片段，收进同一个故事。'"
        :action="search.trim() ? '清除搜索' : tab === 'note' ? '记一笔' : '创建故事'"
        @activate="search.trim() ? search = '' : edit(tab)"
      />
    </div>

    <p role="status">{{ notice }}</p>
    <Editor
      v-if="editor"
      ref="editorView"
      :client="client"
      v-bind="editor"
      :choices="choices"
      :busy="busy"
      :error="error"
      @close="dismissEditor"
      @discard="discardDraft"
      @draft="remember"
      @save="save"
    />
    <Modal
      v-if="dialog === 'reader'"
      open
      title="查看分享码"
      @close="close"
    >
      <SharedReader
        v-if="dialog === 'reader'"
        initial=""
        :read="readCode"
      />
    </Modal>
    <Modal
      v-if="dialog === 'unlock'"
      open
      title="解锁"
      :busy="busy"
      @close="close"
    >
      <form @submit.prevent="unlock">
        <label>
          加密口令
          <FormControl
            v-model="password"
            type="password"
            autocomplete="off"
          />
        </label>
        <p role="alert">{{ error }}</p>
        <button class="primary" :disabled="busy">解锁</button>
        <button
          v-if="restoring"
          type="button"
          :disabled="busy"
          @click="discardDraft"
        >
          丢弃本机草稿
        </button>
      </form>
    </Modal>
    <Modal
      v-if="dialog === 'share'"
      open
      title="分享"
      :busy="busy"
      @close="close"
    >
      <p>
        本次分享
        {{ shareNotes.length }}
        个普通片段，包含正文、照片和后来。加密片段会跳过。
      </p>
      <p>持码人均可查看，有效期 7 天。重新生成会替换旧码。</p>
      <nav class="share-tabs" aria-label="分享方式">
        <button :aria-pressed="shareMode === 'code'" @click="shareMode = 'code'">分享码</button>
        <button :aria-pressed="shareMode === 'image'" @click="shareMode = 'image'">长图</button>
      </nav>
      <div class="actions">
        <button
          v-if="shareMode === 'image'"
          class="primary"
          :disabled="busy || !shareNotes.length"
          @click="share('image')"
        >
          生成长图
        </button>
        <button
          v-if="shareMode === 'code'"
          class="primary"
          :disabled="busy || !shareNotes.length"
          @click="share('code')"
        >
          生成分享码
        </button>
        <button
          v-if="shareMode === 'code'"
          :disabled="busy"
          @click="share('revoke')"
        >撤销分享码</button>
      </div>
      <template v-if="code && shareMode === 'code'">
        <p>分享码 · 至 {{ expires }}</p>
        <code>{{ code }}</code>
        <p class="link">{{ shareLink }}</p>
        <button @click="copy(true)">复制分享码</button> <button @click="copy()">复制查看链接</button>
      </template>
      <template v-if="url && shareMode === 'image'">
        <img
          class="poster"
          :src="url"
          alt="分享长图预览"
        >
        <button v-if="nativeShare" @click="sendImage">分享长图</button>
        <button @click="imageFile && client.files.save(imageFile).catch(e => error = e.message)">保存长图</button>
      </template>
      <p role="status">{{ busy ? '正在处理…' : error || notice }}</p>
    </Modal>
  </main>
</template>
