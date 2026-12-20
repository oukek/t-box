<script setup lang="ts">
import type { ApplicationSearchResult } from '@t-box/app-contracts'
import { applicationSearchQueryLimit } from '@t-box/app-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { vFormulaInput } from '@t-box/ui-kit/formulaInput'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { applicationPlatform, isDiscoverable } from '../../app-runtime/entryPoints'
import { applications } from '../../applications'
import { openApplication } from '../../navigation'
import { panelCandidates } from '../../search-panels/candidates'
import PanelNode from '../../search-panels/PanelNode.vue'
import { useSearchPanel } from '../../search-panels/useSearchPanel'
import { identity } from '../../session'
import { currentSearchApplication, resolveSearchResult, searchApplications } from '../applicationSearch'

const open = ref(false)
const query = ref('')
const busy = ref(false)
const pending = ref(false)
const notice = ref('')
const results = ref<ApplicationSearchResult[]>([])
const field = useTemplateRef<HTMLElement>('field')
const list = useTemplateRef<HTMLElement>('list')
let selection: AbortController | undefined
const platform = applicationPlatform()
const installed = computed(() => applications.value.filter((app) => {
  const entry = appCatalog.entries.find((item) => item.release.appId === app.id)
  const release = entry?.installedRelease ?? entry?.release
  return entry?.installation?.status === 'active' && release?.platforms.includes(platform) &&
    (entry.localOnly || release.permissions.every((grant) => entry.installation?.grants.includes(grant))) &&
    isDiscoverable(app.id)
}))
const currentResults = computed(() => results.value.flatMap((result) => {
  const app = currentSearchApplication(result)
  return app ? [{ result, app }] : []
}))

function show() {
  if (!open.value) {
    query.value = ''
    open.value = true
  }
}
function close() {
  open.value = false
}
function focusSearch() {
  field.value?.querySelector('input')?.focus()
}
const { active: inPanel, previewing, selectedApp, entries: panelEntries, showPanel, editing, presentation, fields, error: panelError, running, composing, invoke, keyDown } =
  useSearchPanel(open, query, () => {
    const input = field.value?.querySelector('input')
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(input.value.length, input.value.length)
  })
const candidates = computed(() => panelCandidates(installed.value, query.value, panelEntries.value))
const cursor = ref('')
const choices = computed(() => [
  ...candidates.value.apps.map(({ id }) => ({ key: 'app:' + id, id, result: undefined })),
  ...currentResults.value.map(({ result, app }) => ({ key: app.id + ':' + result.id, id: app.id, result })),
])
const selected = computed(() => choices.value.find(({ key }) => key === cursor.value) ?? choices.value[0])
watch([query, open], () => {
  cursor.value = ''
}, { flush: 'sync' })
watch([selected, open, query, cursor, inPanel, composing], () => {
  const item = selected.value
  selectedApp.value = item && !item.result && open.value && !inPanel.value && !composing.value && (query.value.trim() || cursor.value)
    ? item.id
    : ''
})

function selectApp(id: string) {
  if (!panelEntries.value.get(id)?.previewOnSelect) {
    void choose(id)
    return
  }
  cursor.value = 'app:' + id
  focusSearch()
  void nextTick(() => list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' }))
}

function moveFocus(event: KeyboardEvent) {
  const fromPanel = event.target instanceof Element && !!event.target.closest('.global-panel')
  if (keyDown(event, fromPanel)) {
    return
  }
  if (inPanel.value) {
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && !(fromPanel && event.target instanceof HTMLInputElement)) {
      const buttons = [...(list.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])]
      const index = buttons.findIndex((button) => button === document.activeElement)
      const next = event.key === 'ArrowDown' ? buttons[index + 1] : index < 0 ? buttons.at(-1) : buttons[index - 1]
      event.preventDefault()
      if (next) {
        next.focus()
      } else {
        focusSearch()
      }
    }
    return
  }
  if (fromPanel || pending.value || !selected.value) {
    return
  }
  if (event.key === 'Escape' && previewing.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = cursor.value = ''
    focusSearch()
  } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault()
    if (!event.repeat) {
      void choose(selected.value.id, selected.value.result)
    }
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault()
    const index = choices.value.indexOf(selected.value)
    const step = event.key === 'ArrowDown' ? 1 : -1
    cursor.value = choices.value[(index + step + choices.value.length) % choices.value.length]!.key
    focusSearch()
    void nextTick(() => list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
}
window.addEventListener('ark-account-leaving', close)
onUnmounted(() => {
  window.removeEventListener('ark-account-leaving', close)
  selection?.abort()
})
watch(() => identity.token, close, { flush: 'sync' })
watch([open, query, () => appCatalog.revision, inPanel, composing], ([shown, value], _previous, onCleanup) => {
  selection?.abort()
  selection = undefined
  pending.value = false
  results.value = []
  notice.value = ''
  const term = value.trim()
  busy.value = shown && !inPanel.value && !composing.value && !!term && term.length <= applicationSearchQueryLimit && !!identity.user
  if (shown && !inPanel.value && term.length > applicationSearchQueryLimit) {
    notice.value = '应用内容搜索限 ' + applicationSearchQueryLimit + ' 字'
  }
  if (!busy.value) {
    return
  }
  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const data = await searchApplications(term, controller.signal)
      if (!controller.signal.aborted) {
        results.value = data.results
        notice.value = data.partial ? '部分应用暂时无法搜索' : ''
      }
    } catch {
      if (!controller.signal.aborted) {
        notice.value = '暂时无法搜索应用内容'
      }
    } finally {
      if (!controller.signal.aborted) {
        busy.value = false
      }
    }
  }, 220)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
}, { flush: 'sync' })

async function choose(appId: string, result?: ApplicationSearchResult) {
  if (pending.value) {
    return
  }
  const controller = new AbortController()
  selection = controller
  pending.value = true
  notice.value = ''
  try {
    const destination = result ? await resolveSearchResult(result, controller.signal) : { appId }
    if (!controller.signal.aborted) {
      await openApplication(destination)
      if (!controller.signal.aborted) {
        close()
      }
    }
  } catch {
    if (!controller.signal.aborted) {
      results.value = results.value.filter((item) => item !== result)
      notice.value = '这条结果已不可用，请重新搜索'
      focusSearch()
    }
  } finally {
    if (selection === controller) {
      selection = undefined
      pending.value = false
    }
  }
}
defineExpose({ show })
</script>

<template>
  <Modal
    :open="open"
    title="全局搜索"
    :style="previewing ? { width: 'min(820px, calc(100% - 32px))' } : undefined"
    @opened="focusSearch"
    @close="close"
  >
    <div class="global-search" @keydown="moveFocus">
      <div ref="field" class="search-field">
        <AppIcon name="search" :size="19" />
        <FormControl
          v-model="query"
          v-formula-input="editing"
          class="search-input"
          type="search"
          flat
          placeholder="搜索应用、内容或输入算式"
          aria-label="搜索应用和内容"
          :maxlength="2100"
          @compositionstart="composing = true"
          @compositionend="composing = false"
        />
      </div>
      <div
        v-if="!composing"
        ref="list"
        class="search-body"
        :class="{ split: previewing }"
      >
        <div
          v-if="!inPanel"
          class="search-results"
          :aria-busy="busy || pending"
        >
          <template v-for="(app, index) in candidates.apps" :key="app.id">
            <small v-if="index === candidates.extraStart" class="more-previews">其他预览</small>
            <div class="search-app" :class="{ current: selected?.key === 'app:' + app.id }">
              <button
                type="button"
                :aria-current="selected?.key === 'app:' + app.id"
                :disabled="pending"
                @mousedown.prevent
                @click="selectApp(app.id)"
              >
                <LauncherIcon
                  :icon="app.icon"
                  :icon-variant="app.iconVariant"
                  :icon-asset="app.iconAsset"
                />
                <span>{{ app.name }}</span>
                <small v-if="panelEntries.get(app.id)?.previewOnSelect && selectedApp !== app.id">预览</small>
                <small v-else-if="!panelEntries.has(app.id)">应用</small>
              </button>
              <button
                v-if="panelEntries.get(app.id)?.previewOnSelect && selectedApp === app.id"
                type="button"
                class="search-app-panel"
                :aria-label="'打开' + app.name"
                :disabled="pending"
                @click="choose(app.id)"
              >打开<AppIcon name="right" :size="13" /></button>
              <button
                v-else-if="panelEntries.has(app.id) && !panelEntries.get(app.id)?.previewOnSelect"
                type="button"
                class="search-app-panel"
                :aria-label="'展开' + app.name + '面板'"
                :disabled="pending"
                @click="showPanel(app.id)"
              >展开面板<AppIcon name="right" :size="13" /></button>
            </div>
          </template>
          <p v-if="notice" role="status">{{ notice }}</p>
          <p v-else-if="busy" role="status">正在搜索应用内容…</p>
          <p v-else-if="query.trim() && !choices.length" role="status">没有找到匹配的结果</p>
          <button
            v-for="{ result, app } in currentResults"
            :key="app.id + ':' + result.id"
            type="button"
            :disabled="pending"
            :aria-current="selected?.key === app.id + ':' + result.id"
            @click="choose(app.id, result)"
          >
            <LauncherIcon
              :icon="app.icon"
              :icon-variant="app.iconVariant"
              :icon-asset="app.iconAsset"
            />
            <span>{{ result.title }}<small v-if="result.detail">{{ result.detail }}</small></span>
            <small>{{ app.name }}</small>
          </button>
        </div>
        <div
          v-if="inPanel || previewing"
          :key="selectedApp"
          class="global-panel"
          :aria-busy="running || !presentation"
        >
          <template v-if="presentation">
            <div v-if="inPanel" class="panel-origin">
              <strong>{{ presentation.name }}</strong>
              <template v-for="action in presentation.panel.actions" :key="action.id">
                <small v-if="action.id === presentation.panel.primary">{{ action.title }} ↵</small>
                <small v-else-if="action.id === presentation.panel.alternate">{{ action.title }} ⇧↵</small>
              </template>
            </div>
            <PanelNode
              :node="presentation.panel.view"
              :actions="presentation.panel.actions"
              :busy="running"
              :fields="fields"
              @field="(id, value) => fields[id] = value"
              @action="invoke"
            />
          </template>
          <p v-if="panelError" role="status">{{ panelError }}</p>
          <p v-else-if="!presentation" role="status">正在准备预览…</p>
        </div>
      </div>
    </div>
  </Modal>
</template>

<style scoped>
.search-field {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 3px 10px;
  border: 1px solid var(--line, #d7e1e9);
  border-radius: 8px;
}
.search-field:focus-within {
  border-color: var(--accent, #297366);
  box-shadow: 0 0 0 1px var(--accent, #297366);
}
.search-field .search-input {
  flex: 1;
  min-width: 0;
  padding: 6px 2px;
  border: 0;
  background: transparent;
  box-shadow: none;
}
.search-field .search-input:focus-visible {
  outline: none;
}
.search-results > p,
.global-panel > p {
  margin: 10px 0;
  color: var(--muted, #526678);
  font-size: 13px;
}
.search-body {
  margin-top: 12px;
}
.search-body.split {
  display: grid;
  grid-template-columns: minmax(185px, 33%) minmax(0, 1fr);
  gap: 15px;
}
.split .search-results {
  border-right: 1px solid var(--line, #d7e1e9);
  padding-right: 12px;
  max-height: min(55dvh, 460px);
  overflow: auto;
  overscroll-behavior: contain;
}
.more-previews {
  display: block;
  margin: 15px 8px 6px;
  color: var(--muted, #526678);
  font-size: 12px;
}
.global-panel {
  min-width: 0;
  max-height: min(55dvh, 460px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 3px;
}
.panel-origin {
  display: flex;
  gap: 12px;
  align-items: baseline;
  margin: 0 2px 12px;
  color: var(--muted, #526678);
  font-size: 13px;
}
.panel-origin strong {
  margin-right: auto;
}
@media (hover: none) {
  .panel-origin small {
    display: none;
  }
}
.search-app.current,
.search-results > button[aria-current='true'] {
  background: color-mix(in srgb, var(--accent, #22826e) 11%, transparent);
  border-radius: 9px;
}
.search-results button > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.search-results button {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 8px;
  min-height: 44px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.search-app {
  display: flex;
  align-items: center;
  gap: 4px;
}
.search-app > button:first-child {
  min-width: 0;
}
.search-results .search-app-panel {
  display: inline-flex;
  flex: none;
  width: auto;
  gap: 2px;
  font-size: 12px;
  min-height: 36px;
  color: var(--accent, #216c5f);
  white-space: nowrap;
}
.search-results button:is(:hover, :focus-visible) {
  background: var(--surface-muted, #eaf2f4);
}
.search-results button small {
  display: block;
  color: var(--muted, #526678);
  font-size: 12px;
}
.search-results button > small {
  white-space: nowrap;
}
.search-results .launcher-icon {
  --icon-size: 27px;
}
@media (max-width: 660px) {
  .search-body.split {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .split .search-results {
    display: flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-bottom: 1px solid var(--line, #d7e1e9);
    padding: 2px 0 8px;
    max-height: none;
  }
  .split .search-results > * {
    flex: none;
    max-width: min(230px, 80%);
    white-space: nowrap;
  }
  .split .more-previews,
  .split .search-app small {
    display: none;
  }
  .split .search-results > p {
    margin: 0;
    white-space: normal;
  }
  .split .global-panel {
    max-height: min(52dvh, 420px);
  }
}
</style>
