import type { ApplicationSystemState } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { ref, watch } from 'vue'
import { networkState, observeNetwork } from './workspaceServices'

const theme = ref<ApplicationSystemState['theme']>('light')
const language = ref('und')
const hidden = ref(false)
let observers = 0
let detach: (() => void) | undefined

function observeEnvironment() {
  if (observers++ === 0) {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)')
    const refresh = () => {
      theme.value = dark?.matches ? 'dark' : 'light'
      language.value = navigator.language || 'und'
      hidden.value = document.hidden
    }
    refresh()
    dark?.addEventListener('change', refresh)
    window.addEventListener('languagechange', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const controller = new AbortController()
    observeNetwork(controller.signal)
    detach = () => {
      controller.abort()
      dark?.removeEventListener('change', refresh)
      window.removeEventListener('languagechange', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }
  return () => {
    if (--observers === 0) {
      detach?.()
      detach = undefined
    }
  }
}

export function createSystemObservation(active: () => boolean, emit: (data: { id: string, state: ApplicationSystemState }) => void, independent = false) {
  let current: { id: string, stop: () => void } | undefined
  const lifecycle = () => hidden.value && !independent ? 'background' : active() ? 'active' : 'inactive'
  const snapshot = (): ApplicationSystemState => ({ lifecycle: lifecycle(), network: networkState.value, theme: theme.value, language: language.value })
  function clear() {
    current?.stop()
    current = undefined
  }
  function request({ id, enabled }: Record<string, unknown>) {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || typeof enabled !== 'boolean') {
      throw SdkErrorCode.INVALID_SUBSCRIPTION()
    }
    if (!enabled) {
      if (current?.id === id) {
        clear()
      }
      return
    }
    if (current?.id !== id) {
      clear()
      const release = observeEnvironment()
      const stop = watch([lifecycle, networkState, theme, language], () => emit({ id, state: snapshot() }))
      current = { id, stop: () => {
        stop()
        release()
      } }
    }
    return snapshot()
  }
  return { clear, request }
}
