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
import { Modal } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { noteDraft } from './draft'
import Editor from './Editor.vue'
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
const row = computed(() => rows.value.find((x) => x.item.id === selected.value))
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
function thumbnail(r: Saved) {
  const c = body(r)
  return c?.kind === 'note' ? c.first.photos[0] : undefined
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
  () => !!imageFile.value && navigator.canShare?.({ files: [imageFile.value] }),
)
async function sendImage() {
  try {
    if (imageFile.value) {
      await navigator.share({ files: [imageFile.value] })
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
  close()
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
    selected.value = e.id
    tab.value = c.kind
    notice.value = locked ? '已加密保存' : '已保存'
    close()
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
    await navigator.clipboard.writeText(onlyCode ? code.value : shareLink.value)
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
  <main class="moments" :class="{ 'detail-open': row }">
    <ApplicationHeader
      application-root
      title="片刻"
      back-label="OS"
      @back="client.navigation.back()"
    >
      <template #actions>
        <button class="primary" @click="edit('note')">＋ 记一笔</button>
      </template>
    </ApplicationHeader>
    <nav class="tabs">
      <button
        :aria-current="tab === 'note' ? 'page' : undefined"
        @click="switchTab('note')"
      >
        生活片段
      </button>
      <button
        :aria-current="tab === 'story' ? 'page' : undefined"
        @click="switchTab('story')"
      >
        我的故事
      </button>
      <button @click="showReader">查看分享码</button>
      <button v-if="tab === 'story'" @click="edit('story')">＋ 新故事</button>
    </nav>
    <div class="layout" :class="{ 'has-detail': row }">
      <aside class="library">
        <FormControl
          v-model="search"
          type="search"
          aria-label="搜索"
          placeholder="搜索文字、人物或地点"
        />
        <p v-if="loading">正在读取…</p>
        <p v-else-if="!visible.length">
          {{
            search
              ? '没有找到匹配的记录'
              : tab === 'note'
                ? '还没有片段，记下今天想留住的一件事。'
                : '可以把几天的片段收进同一个故事。'
          }}
        </p>
        <button
          v-for="r in visible"
          :key="r.item.id"
          class="list-row"
          :class="{ current: selected === r.item.id }"
          @click="select(r)"
        >
          <img
            v-if="thumbnail(r)"
            :src="thumbnail(r)"
            alt=""
            class="list-photo"
          >
          <span>{{ name(r) }}</span>
          <small>{{ date(r) || (r.item.locked ? '需口令' : '故事') }}</small>
        </button>
        <button
          v-if="notes.length && tab === 'note'"
          @click="select(notes[Math.floor(Math.random() * notes.length)]!)"
        >
          随意翻翻
        </button>
      </aside>
      <section v-if="row" class="reading">
        <button class="back" @click="selected = ''">‹ 返回列表</button>
        <template v-if="content">
          <h2>{{ content.kind === 'story' ? content.title : '生活片段' }}</h2>
          <NoteView v-if="content.kind === 'note'" :note="content" />
          <small v-if="content.kind === 'note'">
            {{ [content.person, content.place].filter(Boolean).join(' · ') }}
          </small>
          <template v-else>
            <p v-if="!children.length">这个故事还没有片段。</p>
            <div
              v-for="child in children"
              :key="child.item.id"
              class="story-entry"
            >
              <NoteView
                v-if="body(child)?.kind === 'note'"
                :note="body(child) as Note"
              />
              <button v-else @click="askUnlock(child)">
                已加密片段 · 解锁
              </button>
              <button v-if="child.item.locked && body(child)" @click="lockAll">重新锁定片段</button>
            </div>
          </template>
          <div class="actions">
            <button
              v-if="content.kind === 'note'"
              class="primary"
              @click="edit('later', row)"
            >
              补个后来
            </button>
            <button @click="edit(content.kind, row)">
              {{ content.kind === 'story' ? '整理故事 / 加入片段' : '编辑' }}
            </button>
            <button v-if="!row.item.locked" @click="showShare">分享</button>
            <button v-else @click="lockAll">重新锁定</button>
          </div>
        </template>
        <button v-else @click="askUnlock(row)">{{ name(row) }} · 解锁</button>
      </section>
      <section v-else class="empty">
        <h2>{{ tab === 'note' ? '生活片段' : '我的故事' }}</h2>
        <p>
          {{
            visible.length
              ? '从左侧选择一条阅读。'
              : tab === 'note'
                ? '一句话，一张照片，都可以成为第一笔。'
                : '把有关联的片段放在一起，往后还可以接着写。'
          }}
        </p>
        <button @click="edit(tab)">
          {{ tab === 'note' ? '记一笔' : '创建故事' }}
        </button>
      </section>
    </div>
    <p v-if="error && !editor && !dialog" role="alert">
      {{ error }}
      <button @click="load">重新读取</button>
    </p>
    <p role="status">{{ notice }}</p>
    <Editor
      v-if="editor"
      v-bind="editor"
      :choices="choices"
      :busy="busy"
      :error="error"
      @close="close"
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
      <div class="actions">
        <button :disabled="busy || !shareNotes.length" @click="share('image')">
          生成长图
        </button>
        <button :disabled="busy || !shareNotes.length" @click="share('code')">
          生成分享码
        </button>
        <button :disabled="busy" @click="share('revoke')">撤销分享码</button>
      </div>
      <template v-if="code">
        <p>分享码 · 至 {{ expires }}</p>
        <code>{{ code }}</code>
        <p class="link">{{ shareLink }}</p>
        <button @click="copy(true)">复制分享码</button> <button @click="copy()">复制查看链接</button>
      </template>
      <template v-if="url">
        <img
          class="poster"
          :src="url"
          alt="分享长图预览"
        >
        <button v-if="nativeShare" @click="sendImage">分享长图</button>
        <a :href="url" download="片刻.png">保存长图</a>
      </template>
      <p role="status">{{ busy ? '正在处理…' : error || notice }}</p>
    </Modal>
  </main>
</template>
