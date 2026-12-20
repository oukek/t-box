import type { ApplicationContext, PanelMenu, SearchPanelRequest } from '@t-box/app-contracts'
import { createApplicationRequestId, validPanelMenu } from '@t-box/app-contracts'
import { SdkErrorCode } from '@t-box/app-sdk'
import { shallowReactive } from 'vue'

type Binding = Pick<ApplicationContext, 'appId' | 'releaseId' | 'generation' | 'subject'>
interface Registration extends Binding {
  menu?: PanelMenu
  previewOnSelect: boolean
  active(): boolean
  render(request: SearchPanelRequest, signal: AbortSignal): Promise<unknown>
}
const registrations = shallowReactive(new Map<string, Registration>())

/** Prefer the frontmost window, otherwise the most recently registered live window. */
export function registeredPanel(binding: Binding) {
  const matches = [...registrations.values()].reverse().filter((entry) =>
    entry.appId === binding.appId && entry.releaseId === binding.releaseId &&
    entry.generation === binding.generation && entry.subject === binding.subject)
  return matches.find((entry) => entry.active()) ?? matches[0]
}

export function createPanelScope(key: string, active: () => boolean, send: (name: 'search.request' | 'search.cancel', data: unknown) => void) {
  let current: Registration | undefined
  let token = ''
  const waiting = new Map<string, (result?: unknown) => void>()
  function clear() {
    for (const complete of [...waiting.values()]) {
      complete()
    }
    if (current && registrations.get(key) === current) {
      registrations.delete(key)
    }
    current = undefined
    token = ''
  }
  function request(context: Binding, method: string, args: Record<string, unknown>) {
    const { registrationId, requestId } = args
    if (typeof registrationId !== 'string' || !/^[\w-]{1,80}$/.test(registrationId)) {
      throw SdkErrorCode.INVALID_ARGUMENTS()
    }
    if (method === 'search.respond') {
      if (registrationId === token && current === registrations.get(key) && typeof requestId === 'string') {
        waiting.get(requestId)?.(args.panel)
      }
      return
    }
    if (method === 'search.unregisterPanel') {
      if (registrationId === token) {
        clear()
      }
      return
    }
    if (method !== 'search.registerPanel' || current ||
      Object.keys(args).some((key) => key !== 'registrationId' && key !== 'previewOnSelect' && key !== 'menu') ||
      (args.menu !== undefined && !validPanelMenu(args.menu)) ||
      (args.previewOnSelect !== undefined && typeof args.previewOnSelect !== 'boolean')) {
      throw SdkErrorCode.INVALID_ARGUMENTS('每个窗口只能注册一个搜索面板')
    }
    token = registrationId
    const { appId, generation, releaseId, subject } = context
    const entry: Registration = {
      appId,
      generation,
      releaseId,
      subject,
      menu: args.menu,
      previewOnSelect: args.previewOnSelect === true,
      active,
      render(message, signal) {
        if (signal.aborted || current !== entry || registrations.get(key) !== entry || waiting.size >= 4) {
          return Promise.resolve(null)
        }
        return new Promise((resolve) => {
          const id = createApplicationRequestId()
          const envelope = { registrationId, requestId: id }
          const abort = () => waiting.get(id)?.()
          const timer = setTimeout(abort, 2500)
          signal.addEventListener('abort', abort, { once: true })
          waiting.set(id, (result) => {
            if (!waiting.delete(id)) {
              return
            }
            clearTimeout(timer)
            signal.removeEventListener('abort', abort)
            if (result === undefined) {
              send('search.cancel', envelope)
            }
            resolve(result ?? null)
          })
          send('search.request', { ...message, ...envelope })
        })
      },
    }
    current = entry
    registrations.set(key, entry)
  }
  return { request, clear }
}
