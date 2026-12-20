<script setup lang="ts">
import type { AppClient } from '@t-box/app-sdk'
import type { BoardEntry } from '@t-box/whiteboard-contracts'
import type { TemplateId } from './diagram/templates'
import type { LocalLibrary } from './storage/local'
import type { Card, Preference } from './storage/workspace'
import { Modal } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import FileTrigger from '@t-box/ui-kit/FileTrigger.vue'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { computed, ref, watch } from 'vue'
import { makeTemplate, templateName } from './diagram/templates'
import Thumbnail from './drawing/Thumbnail.vue'
import { behind } from './storage/library'
import Cover from './ui/Cover.vue'
import Glyph from './ui/Glyph.vue'
import PaperDialog from './ui/PaperDialog.vue'
import TemplateGrid from './ui/TemplateGrid.vue'
import TitleDialog from './ui/TitleDialog.vue'

const props = defineProps<{
  client: AppClient
  local: LocalLibrary
  cards: Card[]
  loading: boolean
  failed: boolean
  cloud: boolean
  mac: boolean
  ai: boolean
  prefs: Preference
  multi: boolean
  search: (query: string) => Promise<BoardEntry[]>
}>()
const emit = defineEmits<{
  newBoard: [TemplateId?]
  generate: []
  open: [Card]
  back: []
  rename: [Card, string]
  duplicate: [Card]
  pin: [Card]
  trash: [Card]
  another: [Card]
  notify: [string]
  file: [File]
  settings: [Preference]
  reload: []
}>()
const templates = ref(false)
const settings = ref(false)
const action = ref<Card>()
const rename = ref<Card>()
const trash = ref<Card>()
const featured = (['flow', 'mind', 'swimlane', 'kanban'] as TemplateId[]).map((id) => ({
  id,
  title: templateName(id),
  doc: makeTemplate(id),
}))
const tab = ref<'all' | 'star' | 'trash'>('all')
const query = ref('')
const results = ref<string[]>([])
watch(query, (value, _, cleanup) => {
  results.value = []
  const q = value.trim()
  if (!q || !props.cloud) {
    return
  }
  let active = true
  const t = setTimeout(
    () =>
      void props
        .search(q)
        .then((rows) => {
          if (active) {
            results.value = rows.map((r) => r.id)
          }
        })
        .catch(() => {}),
    350,
  )
  cleanup(() => {
    active = false
    clearTimeout(t)
  })
})
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return props.cards.filter((c) => {
    if (tab.value === 'trash' ? !c.deleted : c.deleted) {
      return false
    }
    if (tab.value === 'star' && !c.pinned) {
      return false
    }
    return (
      !q ||
      [c.title, c.local?.search].some((t) => t?.toLowerCase().includes(q)) ||
      results.value.includes(c.id)
    )
  })
})
function time(value: string) {
  const d = new Date(value)
  return isNaN(+d)
    ? ''
    : d.toLocaleString('zh-CN', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
}
function choose(op: 'rename' | 'trash' | 'duplicate' | 'another') {
  const row = action.value
  if (!row) {
    return
  }
  action.value = undefined
  if (op === 'rename') {
    rename.value = row
  } else if (op === 'trash') {
    trash.value = row
  } else if (op === 'another') {
    emit('another', row)
  } else {
    emit('duplicate', row)
  }
}
function create(id: TemplateId) {
  templates.value = false
  emit('newBoard', id)
}
</script>

<template>
  <section class="gallery">
    <ApplicationHeader
      application-root
      title="画板"
      back-label="OS"
      @back="emit('back')"
    >
      <template #actions>
        <FileTrigger
          class="btn compact"
          :select="client.files.selectLocal"
          source="files"
          accept=".arkboard,.json,image/png,image/jpeg,image/webp"
          aria-label="导入原稿或图片"
          title="导入原稿或图片"
          @files="emit('file', $event[0])"
          @error="emit('notify', $event)"
        ><Glyph name="importFile" :size="16" />导入</FileTrigger>
        <button
          class="icon-btn"
          title="新画板偏好"
          aria-label="新画板偏好"
          @click="settings = true"
        >
          <Glyph name="sliders" />
        </button>
      </template>
    </ApplicationHeader>
    <main class="gallery-scroll">
      <div class="library-body">
        <div class="form-line">
          <h2>新建画板</h2>
          <button class="link" @click="templates = true">全部模板<Glyph name="right" :size="14" /></button>
        </div>
        <div class="featured">
          <button class="blank" @click="emit('newBoard')">
            <span class="tile"><i><Glyph name="plus" :size="23" /></i></span>
            空白画板
          </button>
          <button
            v-for="t in featured"
            :key="t.id"
            @click="create(t.id)"
          >
            <span class="tile"><Thumbnail :doc="t.doc" :padding="28" /></span>{{ t.title }}
          </button>
        </div>
        <div class="library-header">
          <div class="tabs">
            <button :aria-pressed="tab === 'all'" @click="tab = 'all'">最近</button>
            <button :aria-pressed="tab === 'star'" @click="tab = 'star'">收藏</button>
            <button :aria-pressed="tab === 'trash'" @click="tab = 'trash'">回收站</button>
          </div>
          <div class="library-actions">
            <label class="search"><Glyph name="search" :size="16" /><FormControl
              v-model="query"
              flat
              aria-label="搜索画板"
              placeholder="搜索画板"
              maxlength="100"
            /></label>
            <button class="btn primary compact" @click="emit('generate')">
              <Glyph :name="ai ? 'sparkle' : 'arrange'" :size="16" />{{ ai ? '生成图形' : '文字转图' }}
            </button>
          </div>
        </div>
        <div v-if="loading && !cards.length" class="empty"><span class="spinner" /></div>
        <div v-else-if="!filtered.length" class="empty">
          <svg
            v-if="tab === 'all' && !query"
            width="132"
            height="88"
            viewBox="0 0 132 88"
            aria-hidden="true"
          >
            <rect
              x="26"
              y="15"
              width="78"
              height="62"
              rx="9"
              fill="#dfefed"
              transform="rotate(-11 65 46)"
            />
            <g transform="rotate(6 71 41)">
              <rect
                x="34"
                y="9"
                width="71"
                height="63"
                rx="8"
                fill="#fff"
                stroke="#b5d9d5"
                stroke-width="1.4"
              />
              <path
                d="M48 51q2-21 12-20t3 14q-7 12 3 9t17-18l10 9"
                stroke="#099487"
                fill="none"
                stroke-width="2.8"
                stroke-linecap="round"
              />
            </g>
            <g transform="rotate(34 99 38)">
              <rect
                x="94"
                y="8"
                width="10"
                height="49"
                rx="4"
                fill="#f6b841"
              />
              <path d="M94 54h10l-5 13z" fill="#f1cb94" />
              <path d="M97 62l2 5 2-5" fill="#365158" />
              <path
                d="M94 15h10"
                stroke="white"
                stroke-width="2"
              />
            </g>
          </svg>
          <strong>{{
            query
              ? '没找到相关画板'
              : tab === 'star'
                ? '还没有收藏'
                : tab === 'trash'
                  ? '回收站是空的'
                  : '从一张空白画板或模板开始'
          }}</strong>
          <small v-if="tab === 'all' && !query">{{ cloud && prefs.accountDefault ? '首次编辑后先存入本机，再同步到账号画板库。' : '第一次编辑后自动保存在本机，随时可以回来继续画。' }}</small>
        </div>
        <div v-else class="cards">
          <article v-for="c in filtered" :key="c.id">
            <button
              class="cover-button"
              :aria-label="c.title"
              :disabled="c.deleted"
              @click="emit('open', c)"
            >
              <Cover :card="c" :local="local" />
            </button>
            <button
              v-if="!c.deleted"
              class="favorite"
              :aria-label="c.pinned ? '取消收藏' : '收藏画板'"
              :aria-pressed="c.pinned"
              @click="emit('pin', c)"
            >
              <Glyph
                name="star"
                :size="16"
                :solid="c.pinned"
              />
            </button>
            <div class="card-line">
              <button
                class="card-text"
                :disabled="c.deleted"
                @click="emit('open', c)"
              >
                <strong>{{ c.title }}</strong><small>{{
                  c.local?.remote === undefined && !c.account
                    ? '本机'
                    : c.local && behind(c.local)
                      ? '待同步'
                      : '账号'
                }}
                  · {{ time(c.updated) }}</small>
              </button>
              <button
                v-if="!c.deleted"
                class="icon-btn"
                aria-label="画板操作"
                @click="action = c"
              >
                <Glyph name="more" />
              </button>
              <button
                v-else
                class="link"
                @click="emit('trash', c)"
              >恢复</button>
            </div>
          </article>
        </div>
        <button
          v-if="failed"
          class="link retry"
          @click="emit('reload')"
        >重新读取账号画板</button>
      </div>
    </main>
  </section>
  <Modal
    :open="templates"
    title="从模板开始"
    class="templates-dialog"
    @close="templates = false"
  ><TemplateGrid
    v-if="templates"
    @select="create"
  /></Modal>
  <PaperDialog
    v-if="settings"
    defaults
    v-bind="prefs"
    :cloud="cloud"
    :mac="mac"
    @close="settings = false"
    @apply="
      (paper, background, resume, accountDefault) => {
        emit('settings', { paper, background, resume, accountDefault })
        settings = false
      }
    "
  />
  <Modal
    :open="!!action"
    :title="action?.title || '画板操作'"
    @close="action = undefined"
  >
    <div class="board-menu">
      <button @click="choose('rename')"><Glyph name="pen" />重命名</button>
      <button @click="choose('duplicate')"><Glyph name="copy" />创建副本</button>
      <button v-if="multi" @click="choose('another')"><Glyph name="fullscreen" />在新窗口打开</button>
      <button @click="choose('trash')"><Glyph name="trash" />移到回收站</button>
    </div>
  </Modal>
  <TitleDialog
    v-if="rename"
    title="重命名画板"
    :value="rename.title"
    @close="rename = undefined"
    @submit="
      (title) => {
        if (rename) emit('rename', rename, title)
        rename = undefined
      }
    "
  />
  <Modal
    :open="!!trash"
    title="移到回收站？"
    @close="trash = undefined"
  >
    <p>「{{ trash?.title }}」和历史版本将保留，可以随时恢复。</p>
    <template #footer><button class="btn" @click="trash = undefined">取消</button><button
      class="btn primary"
      @click="() => { trash && emit('trash', trash); trash = undefined }"
    >
      移到回收站
    </button></template>
  </Modal>
</template>

<style src="./ui/gallery.css"></style>
