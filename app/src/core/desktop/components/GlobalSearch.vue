<script setup lang="ts">
import type { ApplicationSearchResult } from '@t-box/app-contracts'
import { applicationSearchQueryLimit } from '@t-box/app-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import { vFormulaInput } from '@t-box/ui-kit/formulaInput'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { applicationPlatform, isDiscoverable } from '../../app-runtime/entryPoints'
import { applications } from '../../applications'
import { openApplication } from '../../navigation'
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
const quickApps = computed(() => applications.value.filter((app) => {
  const entry = appCatalog.entries.find((item) => item.release.appId === app.id)
  const release = entry?.installedRelease ?? entry?.release
  return entry?.installation?.status === 'active' && release?.platforms.includes(platform) &&
    (entry.localOnly || release.permissions.every((grant) => entry.installation?.grants.includes(grant))) &&
    isDiscoverable(app.id) &&
    [app.name, app.id].some((label) => label.toLowerCase().includes(query.value.trim().toLowerCase()))
}).slice(0, 8))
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
const { active: inPanel, entries: panelEntries, showPanel, editing, presentation, fields, error: panelError, running, composing, invoke, keyDown } =
  useSearchPanel(open, query, () => {
    const input = field.value?.querySelector('input')
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(input.value.length, input.value.length)
  })
function resultButtons() {
  return [...(list.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])]
}
function moveFocus(event: KeyboardEvent) {
  if (keyDown(event) || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
    return
  }
  const buttons = resultButtons()
  const index = buttons.findIndex((button) => button === document.activeElement)
  if (event.key === 'Enter') {
    if (index === -1 && buttons[0]) {
      event.preventDefault()
      buttons[0].click()
    }
    return
  }
  event.preventDefault()
  const next = event.key === 'ArrowDown' ? buttons[index + 1] : index < 0 ? buttons.at(-1) : buttons[index - 1]
  if (next) {
    next.focus()
  } else {
    focusSearch()
  }
}
onUnmounted(() => selection?.abort())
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
        v-if="inPanel"
        ref="list"
        class="global-panel"
        :aria-busy="running || !presentation"
      >
        <template v-if="presentation">
          <div class="panel-origin">
            <strong>{{ presentation.name }}</strong>
            <template v-for="action in presentation.panel.actions" :key="action.id">
              <small v-if="action.id === presentation.panel.primary">{{ action.title }} ↵</small>
              <small v-else-if="action.id === presentation.panel.alternate">{{ action.title }} ⇧↵</small>
            </template>
          </div>
          <PanelNode
            :key="presentation.ticket"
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
      <template v-else-if="!composing">
        <p v-if="notice" role="status">{{ notice }}</p>
        <p v-else-if="busy" role="status">正在搜索应用内容…</p>
        <p v-else-if="query.trim() && !currentResults.length && !quickApps.length" role="status">没有找到匹配的结果</p>
        <div
          ref="list"
          class="search-results"
          :aria-busy="busy || pending"
        >
          <div
            v-for="app in quickApps"
            :key="app.id"
            class="search-app"
          >
            <button
              type="button"
              :disabled="pending"
              @click="choose(app.id)"
            >
              <LauncherIcon
                :icon="app.icon"
                :icon-variant="app.iconVariant"
                :icon-asset="app.iconAsset"
              />
              <span>{{ app.name }}</span><small v-if="!panelEntries.has(app.id)">应用</small>
            </button>
            <button
              v-if="panelEntries.has(app.id)"
              type="button"
              class="search-app-panel"
              :aria-label="'展开' + app.name + '面板'"
              :disabled="pending"
              @click="showPanel(app.id)"
            >展开面板<AppIcon name="right" :size="13" /></button>
          </div>
          <button
            v-for="{ result, app } in currentResults"
            :key="app.id + ':' + result.id"
            type="button"
            :disabled="pending"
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
      </template>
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
.global-search > p,
.global-panel > p {
  margin: 10px 0;
  color: var(--muted, #526678);
  font-size: 13px;
}
.global-panel {
  margin-top: 12px;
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
.search-results {
  margin-top: 8px;
}
.search-results button {
  display: grid;
  grid-template-columns: auto 1fr auto;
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
</style>
