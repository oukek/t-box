import type { Ref } from 'vue'
import type { PanelPresentation } from './session'
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { copyText } from '../clipboard'
import { openApplication } from '../navigation'
import { identity } from '../session'
import { matchPanel, replacePanelQuery } from './match'
import { createPanelSession, panelFields } from './session'
import { currentPanelSource, panelSources } from './sources'

export function useSearchPanel(open: Ref<boolean>, query: Ref<string>, focus: () => void) {
  const composing = ref(false)
  const presentation = shallowRef<PanelPresentation>()
  const fields = ref<Record<string, string>>({})
  const error = ref('')
  const running = ref(false)
  const revision = ref(0)
  const selectedApp = ref('')
  const entries = computed(() => new Map(panelSources.value.map((source) => [source.appId, source])))
  const explicit = computed(() => open.value && !composing.value ? matchPanel(query.value, panelSources.value) : undefined)
  const active = computed(() => !!explicit.value)
  const match = computed(() => {
    if (active.value || !open.value || composing.value) {
      return explicit.value
    }
    const source = entries.value.get(selectedApp.value)
    // Selection is a local empty-argument request, even when the search text is a fuzzy match.
    return source?.previewOnSelect ? { source, query: '', ambiguous: false as const } : undefined
  })
  const previewing = computed(() => !active.value && !!match.value)
  const editing = {
    accepts(value: string) {
      const target = matchPanel(value, panelSources.value)
      return !!target && !target.ambiguous && !!target.source.pattern
    },
  }
  const session = createPanelSession({
    surface: 'search',
    current: currentPanelSource,
    saveFailed() {
      error.value = '已回填，未能在本机保存记录'
    },
    copy: copyText,
    invalidate: () => revision.value++,
    open: async (appId, params) => {
      await openApplication({ appId, params })
    },
  })
  // A registration disappearing must not turn its private argument into a global search.
  watch(panelSources, (next, previous) => {
    if (!open.value) {
      return
    }
    const before = matchPanel(query.value, previous)
    const after = matchPanel(query.value, next)
    if (before && (before.ambiguous || !after || after.ambiguous || before.source !== after.source)) {
      query.value = ''
    }
  }, { flush: 'sync' })
  function showPanel(appId: string) {
    const source = entries.value.get(appId)
    if (source && !source.selectionOnly) {
      query.value = replacePanelQuery(source, '')
      // Keep the focus inside the original gesture so iOS can show the keyboard.
      focus()
      void nextTick(focus)
    }
  }
  let generation = 0
  let waiting: boolean | undefined
  function present(value?: PanelPresentation) {
    presentation.value = value
    fields.value = value ? panelFields(value.panel.view) : {}
    error.value = value ? '' : '面板暂时不可用，请重新输入'
    if (waiting !== undefined) {
      const id = waiting ? value?.panel.alternate : value?.panel.primary
      waiting = undefined
      if (id) {
        void invoke(id)
      }
    }
  }
  // A badge or a different app's new panel must not reset focused fields or ANS.
  watch([() => match.value?.ambiguous ? true : match.value?.source, () => match.value && !match.value.ambiguous ? match.value.query : undefined, revision, () => identity.token], (next, previous, cleanup) => {
    const target = match.value
    const ticket = ++generation
    waiting = undefined
    // Keep the mounted view during a same-session background update only.
    // The old ticket must not be actionable while the refreshed view is built.
    const refreshing = !!presentation.value && next[2] !== previous[2] &&
      next[0] === previous[0] && next[1] === previous[1] && next[3] === previous[3]
    if (!refreshing) {
      presentation.value = undefined
    }
    running.value = refreshing
    error.value = ''
    if (!target || target.ambiguous) {
      session.clear()
      if (target?.ambiguous) {
        error.value = '应用重名，请用应用 ID 和空格指定目标'
      }
      return
    }
    const load = async () => {
      try {
        const result = await session.render(target.source, target.query)
        if (generation === ticket) {
          running.value = false
          present(result)
        }
      } catch {
        if (generation === ticket) {
          running.value = false
          present()
        }
      }
    }
    if (target.source.registration) {
      session.clear()
      const timer = setTimeout(load, 100)
      cleanup(() => clearTimeout(timer))
    } else {
      void load()
    }
  }, { flush: 'sync' })
  async function invoke(id: string) {
    const view = presentation.value
    if (!view || running.value || !id) {
      return
    }
    const ticket = generation
    running.value = true
    try {
      const result = await session.invoke(view.ticket, id, { ...fields.value })
      if (generation !== ticket) {
        return
      }
      if (result?.type === 'render') {
        present(result.updated)
      } else if (result?.type === 'fill') {
        if (query.value === result.text) {
          revision.value++
        } else {
          query.value = result.text
        }
        await nextTick()
        focus()
      } else if (result?.type === 'close') {
        open.value = false
      } else {
        present()
      }
    } catch {
      if (generation === ticket) {
        error.value = '操作未完成，请重试'
      }
    } finally {
      if (generation === ticket) {
        running.value = false
      }
    }
  }
  function keyDown(event: KeyboardEvent, fromPanel = false) {
    if (event.isComposing || event.keyCode === 229 || composing.value) {
      return true
    }
    if (!active.value && !(previewing.value && fromPanel)) {
      return false
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      query.value = ''
      focus()
      return true
    }
    if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault()
      const panel = presentation.value?.panel
      const id = event.shiftKey ? panel?.alternate : panel?.primary
      if (!event.repeat && !running.value) {
        if (id) {
          void invoke(id)
        } else if (!panel && !error.value) {
          waiting = event.shiftKey
        }
      }
      return true
    }
    return false
  }
  onScopeDispose(() => {
    generation++
    session.clear()
  })
  return { active, previewing, selectedApp, entries, showPanel, editing, presentation, fields, error, running, composing, invoke, keyDown }
}
