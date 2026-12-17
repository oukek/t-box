<script setup lang="ts">
import type { ApplicationSearchResult } from '@t-box/app-contracts'
import type { ApplicationDestination } from '@t-box/shared'
import { applicationSearchQueryLimit } from '@t-box/app-contracts'
import { AppIcon, Modal } from '@t-box/ui-kit'
import FormControl from '@t-box/ui-kit/FormControl.vue'
import LauncherIcon from '@t-box/ui-kit/LauncherIcon.vue'
import { computed, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { appCatalog } from '../../app-runtime/catalog'
import { applicationPlatform, isDiscoverable } from '../../app-runtime/entryPoints'
import { applications, getApplication } from '../../applications'
import { openApplication } from '../../navigation'
import { request } from '../../network'
import { identity } from '../../session'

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
  const app = getApplication(result.appId)
  const entry = appCatalog.entries.find((item) => item.release.appId === result.appId)
  const release = entry?.installedRelease ?? entry?.release
  if (app && isDiscoverable(app.id) && entry?.installation?.status === 'active' && entry.installation.generation === result.generation &&
    entry.installation.releaseId === result.releaseId && release?.platforms.includes(platform) && release.permissions.every((grant) => entry.installation?.grants.includes(grant))) {
    return [{ result, app }]
  }
  return []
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
function resultButtons() {
  return [...(list.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])]
}
function moveFocus(event: KeyboardEvent) {
  if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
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
watch([open, query, () => appCatalog.revision], ([shown, value], _previous, onCleanup) => {
  selection?.abort()
  selection = undefined
  pending.value = false
  results.value = []
  notice.value = ''
  const term = value.trim()
  busy.value = shown && !!term && !!identity.user
  if (!busy.value) {
    return
  }
  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const { data } = await request<{ data: { results: ApplicationSearchResult[], partial: boolean } }>(`/host/search?${new URLSearchParams({ q: term, platform })}`, { signal: controller.signal, timeoutMs: 6500 })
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
    const { id, releaseId, generation, accountScope } = result ?? {}
    const destination = result
      ? (await request<{ data: ApplicationDestination }>('/host/search/open', {
          method: 'POST',
          body: JSON.stringify({ id, releaseId, generation, accountScope, appId, platform }),
          signal: controller.signal,
          timeoutMs: 6500,
        })).data
      : { appId }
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
          class="search-input"
          type="search"
          flat
          placeholder="搜索已安装的应用和内容"
          aria-label="搜索应用和内容"
          :maxlength="applicationSearchQueryLimit"
        />
      </div>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-else-if="busy" role="status">正在搜索应用内容…</p>
      <p v-else-if="query.trim() && !currentResults.length && !quickApps.length" role="status">没有找到匹配的结果</p>
      <div
        ref="list"
        class="search-results"
        :aria-busy="busy || pending"
      >
        <button
          v-for="app in quickApps"
          :key="app.id"
          type="button"
          :disabled="pending"
          @click="choose(app.id)"
        >
          <LauncherIcon
            :icon="app.icon"
            :icon-variant="app.iconVariant"
            :icon-asset="app.iconAsset"
          />
          <span>{{ app.name }}</span><small>应用</small>
        </button>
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
.global-search p {
  margin: 10px 0;
  color: var(--muted, #526678);
  font-size: 13px;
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
