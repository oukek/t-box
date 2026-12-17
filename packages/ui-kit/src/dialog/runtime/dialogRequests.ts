import type { Component, InjectionKey } from 'vue'
import type { DialogOptions, DialogScope, LocalDialogs, RegisteredDialog } from './types'
import type { DialogQueue } from './XlosDialogRuntime'
import { inject, onScopeDispose, provide, shallowRef } from 'vue'
import { ErrorCode } from './error-codes'
import { getXlosDialogInstance, XlosDialogRuntime } from './XlosDialogRuntime'

export type { DialogOptions } from './types'
export type { DialogViewRuntime } from './XlosDialogRuntime'
export { getXlosDialogInstance, XlosDialogRuntime } from './XlosDialogRuntime'

const desktopKey: InjectionKey<DialogQueue> = Symbol('desktopDialogs')
const windowKey: InjectionKey<DialogQueue> = Symbol('windowDialogs')
const windowScopeKey: InjectionKey<boolean> = Symbol('nearestDialogScope')
const registrations = new Map<string, RegisteredDialog>()

export function registerXlosDialog(dialog: RegisteredDialog & { name: string, dialogName?: string }) {
  registrations.set(dialog.dialogName || dialog.name, dialog)
}

export function provideDialogRequests(scope: 'system' | 'window') {
  const requests = shallowRef<XlosDialogRuntime[]>([])
  const queue: DialogQueue = { dialogs: requests, active: true }
  const cancelAll = () => requests.value.forEach((dialog) => dialog.cancel())
  provide(scope === 'system' ? desktopKey : windowKey, queue)
  provide(windowScopeKey, scope === 'window')
  onScopeDispose(() => {
    queue.active = false
    cancelAll()
  })
  return { requests, cancelAll }
}

function useDialogRequests(defaultScope: DialogScope, local: LocalDialogs = {}) {
  const hosts = {
    desktop: inject(desktopKey, undefined),
    window: inject(windowKey, undefined),
  }
  if (!hosts[defaultScope]) {
    throw ErrorCode.HOST_UNAVAILABLE()
  }
  const owned = new Set<XlosDialogRuntime>()
  let disposed = false
  onScopeDispose(() => {
    disposed = true
    owned.forEach((dialog) => dialog.cancel())
  })
  function getRuntime(name: string, options: DialogOptions | undefined, single: boolean) {
    const entry = Object.hasOwn(local, name) ? local[name] : registrations.get(name)
    if (!entry) {
      throw ErrorCode.COMPONENT_UNREGISTERED(`未注册弹窗组件 ${name}`)
    }
    const registered = typeof entry === 'object' && 'component' in entry ? entry as RegisteredDialog : undefined
    const component = registered?.component ?? entry as Component
    const defaults = (component as Component & { dialogOptions?: DialogOptions }).dialogOptions
    const scope: DialogScope = options?.scope ?? registered?.opts?.scope ?? defaults?.scope ?? defaultScope
    const config = { ...defaults, ...registered?.opts, ...options, scope }
    const host = hosts[scope]
    if (!host) {
      throw ErrorCode.HOST_UNAVAILABLE()
    }
    if (single) {
      const existing = host.dialogs.value.find((dialog) => dialog.single && dialog.name === name)
      if (existing) {
        return existing
      }
    }
    const dialog = new XlosDialogRuntime(
      host,
      () => !disposed,
      name,
      component,
      config,
      single,
      () => owned.delete(dialog),
      () => owned.add(dialog),
    )
    return dialog
  }
  return {
    get: (name: string, options?: DialogOptions) => getRuntime(name, options, false),
    getSingle: (name: string, options?: DialogOptions) => getRuntime(name, options, true),
    getInstance: getXlosDialogInstance,
    registerDialog: registerXlosDialog,
    registerGlobal: (name: string, component: Component, opts?: DialogOptions) => registerXlosDialog({ name, component, opts }),
    closeAll: () => Promise.all(hosts[defaultScope]!.dialogs.value.map((dialog) => dialog.close())),
  }
}

export function useXlosDialog(local?: LocalDialogs, options?: { defaultScope?: DialogScope }) {
  const scope = options?.defaultScope ?? (inject(windowScopeKey, false) ? 'window' : 'desktop')
  return useDialogRequests(scope, local)
}

export function useXlosWindowDialog(local?: LocalDialogs) {
  return useDialogRequests('window', local)
}
