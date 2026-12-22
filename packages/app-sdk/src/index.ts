import type {
  ApplicationActionCall,
  ApplicationBridgeEvent,
  ApplicationContext,
  ApplicationDockStatus,
  ApplicationFile,
  ApplicationFileContent,
  ApplicationLayout,
  ApplicationReceivers,
  ApplicationSession,
  ApplicationTask,
  ApplicationUpdateInfo,
  CrossApplicationAction,
  FilePickerSource,
  FilePickOptions,
  HostMethod,
  InstalledApplicationAction,
  OpenWithInput,
  PrivateFileScope,
  SharedAction,
  ShortcutTemplateInput,
} from '@t-box/app-contracts'
import {
  APPLICATION_FILE_MAX_BYTES,
  createApplicationRequestId,
} from '@t-box/app-contracts'
import { withPickerSources } from './browser-picker.js'
import { createCommands } from './commands.js'
import { createDatabase } from './database.js'
import { createDeviceClient } from './device.js'
import { SdkErrorCode } from './error-codes.js'
import { createPermissions } from './permissions.js'
import { AppSdkError } from './sdk-error.js'
import { createSearchPanels } from './search-panel.js'
import { createSettings } from './settings.js'
import { createSystemEvents } from './system.js'

import { imageDataUrl, processImage, workspaceClient } from './workspace.js'

export { browserDevice } from './browser-device.js'
export { APPLICATION_FILE_MAX_BYTES }

export type { Command } from './commands.js'
export type * from './database.js'
export { SdkErrorCode } from './error-codes.js'

export { AppSdkError } from './sdk-error.js'
export type { SearchPanelRenderer } from './search-panel.js'
export type { SettingEntry } from './settings.js'
export type { SystemEvents } from './system.js'

export interface RequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  /** Reuse this key after an unknown write outcome; the SDK never retries writes automatically. */
  idempotencyKey?: string
}
/** Implemented by the host adapter or the isolated MessageChannel adapter. No framework dependency. */
export interface AppTransport {
  nativeFilePicker?: boolean
  onShortcut?(handle: (shortcut: string) => boolean): () => void
  getLayout?(): ApplicationLayout | null
  call<T>(
    method: HostMethod,
    args: unknown,
    options?: RequestOptions,
  ): Promise<T>
  listen(listener: (event: ApplicationBridgeEvent) => void): () => void
  close(): void
}
export type AppClient = ReturnType<typeof createAppClient>
export function createAppClient(transport: AppTransport) {
  let closed = false
  let updateHandler:
    | {
      id: string
      show(
        update: ApplicationUpdateInfo,
        options: { signal: AbortSignal },
      ): boolean | void | Promise<boolean | void>
    } |
    undefined
  let updateAbort: AbortController | undefined
  const requests = new Set<AbortController>()
  const stateListeners = new Set<(event: ApplicationBridgeEvent) => void>()
  const layoutListeners = new Set<(layout: ApplicationLayout | null) => void>()
  const authListeners = new Set<(session: ApplicationSession) => void>()
  const closeListeners = new Set<(reason: AppSdkError) => void>()
  const interactionListeners = new Set<() => void>()
  const taskListeners = new Set<(tasks: ApplicationTask[]) => void>()
  const navigationListeners = new Set<
    (params: Record<string, string>) => void
  >()
  const subscriptions = new Map<
    string,
    {
      receive(value: unknown): void
      error?(error: AppSdkError): void
      stop(): void
    }
  >()
  const report = (callback: () => void) => {
    try {
      callback()
    } catch (error) {
      console.error('Application SDK listener failed', error)
    }
  }
  function abortRequests(reason: AppSdkError) {
    for (const controller of requests) {
      controller.abort(reason)
    }
  }
  const permissions = createPermissions(call)
  const storageChanges = new Set<(key: string) => void>()
  const panels = createSearchPanels(call)
  const commands = createCommands(call)
  const database = createDatabase(call, report)
  const settings = createSettings(call)
  const system = createSystemEvents(call, report)
  const stopShortcuts = transport.onShortcut?.(commands.shortcut)
  const stopListening = transport.listen((event) => {
    if (closed) {
      return
    }
    if (event.name.startsWith('search.')) {
      panels.receive(event.name, event.data)
      return
    }
    if (event.name === 'storage.changed') {
      const { key } = event.data as { key: string }
      for (const listener of storageChanges) {
        report(() => listener(key))
      }
      return
    }
    if (event.name === 'database.changed') {
      database.receive(event.data)
      return
    }
    system.receive(event)
    if (event.name === 'runtime.system') {
      return
    }
    if (event.name === 'runtime.state') {
      for (const listener of stateListeners) {
        report(() => listener(event))
      }
      return
    }
    if (event.name === 'runtime.update') {
      const data = event.data as {
        promptId: string
        update: ApplicationUpdateInfo | null
      }
      updateAbort?.abort()
      updateAbort = undefined
      if (!data.update || !updateHandler) {
        return
      }
      const handler = updateHandler
      const abort = new AbortController()
      updateAbort = abort
      void Promise.resolve()
        .then(() => {
          if (closed || abort.signal.aborted || updateHandler !== handler) {
            return false
          }
          return handler.show(data.update!, { signal: abort.signal })
        })
        .then(
          (result) => result !== false,
          () => false,
        )
        .then((shown) => {
          if (!closed && !abort.signal.aborted && updateHandler === handler) {
            return call('updates.respond', { promptId: data.promptId, shown })
          }
        })
        .catch(() => {})
    } else if (event.name === 'runtime.layout') {
      for (const listener of layoutListeners) {
        report(() => listener(transport.getLayout?.() ?? null))
      }
    } else if (event.name === 'device.permissions.changed') {
      permissions.notify(report)
    } else if (event.name === 'settings.open') {
      report(() => settings.open(event.data))
    } else if (event.name === 'settings.cleared') {
      settings.clear()
    } else if (event.name === 'commands.run') {
      report(() => commands.run(event.data))
    } else if (event.name === 'auth.changed') {
      database.clear()
      permissions.clear()
      commands.clear()
      panels.clear()
      storageChanges.clear()
      settings.clear()
      for (const listener of stateListeners) {
        report(() => listener(event))
      }
      updateAbort?.abort()
      updateHandler = undefined
      const reason = SdkErrorCode.SESSION_CHANGED()
      abortRequests(reason)
      for (const subscription of subscriptions.values()) {
        if (subscription.error) {
          report(() => subscription.error!(reason))
        }
        subscription.stop()
      }
      for (const listener of authListeners) {
        report(() => listener(event.data as ApplicationSession))
      }
    } else if (event.name === 'tasks.changed') {
      for (const listener of taskListeners) {
        report(() => listener(event.data as ApplicationTask[]))
      }
    } else if (event.name === 'runtime.navigation') {
      for (const listener of navigationListeners) {
        report(() => listener(event.data as Record<string, string>))
      }
    } else if (event.name === 'runtime.interactions.cancelled') {
      for (const listener of interactionListeners) {
        report(listener)
      }
    } else if (event.name === 'runtime.closed') {
      dispose(AppSdkError.from(event.data))
    } else {
      const data = event.data as {
        subscriptionId: string
        value?: unknown
        error?: unknown
      }
      const subscription = subscriptions.get(data?.subscriptionId)
      if (!subscription) {
        return
      }
      if (event.name === 'app.event') {
        report(() => subscription.receive(data.value))
      } else if (subscription.error) {
        report(() => subscription.error!(AppSdkError.from(data.error)))
      }
    }
  })
  function dispose(reason = SdkErrorCode.APP_CLOSED()) {
    if (closed) {
      return
    }
    closed = true
    database.clear()
    system.dispose()
    updateAbort?.abort()
    updateHandler = undefined
    abortRequests(reason)
    permissions.clear()
    stopShortcuts?.()
    commands.clear()
    panels.clear()
    storageChanges.clear()
    settings.clear()
    stopListening()
    transport.close()
    for (const listener of closeListeners) {
      report(() => listener(reason))
    }
    authListeners.clear()
    closeListeners.clear()
    interactionListeners.clear()
    taskListeners.clear()
    navigationListeners.clear()
    layoutListeners.clear()
    for (const listener of stateListeners) {
      report(() => listener({ type: 'event', name: 'runtime.closed', data: null }))
    }
    stateListeners.clear()
    for (const subscription of subscriptions.values()) {
      subscription.stop()
    }
    subscriptions.clear()
  }
  async function call<T>(
    method: HostMethod,
    args: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    if (closed) {
      throw SdkErrorCode.APP_CLOSED()
    }
    const timeoutMs = options.timeoutMs ?? 15000
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
      throw SdkErrorCode.INVALID_TIMEOUT()
    }
    const controller = new AbortController()
    requests.add(controller)
    const abort = () => controller.abort(SdkErrorCode.REQUEST_CANCELLED())
    const signal = options.signal
    if (signal?.aborted) {
      abort()
    } else {
      signal?.addEventListener('abort', abort, { once: true })
    }
    let rejectAbort!: (reason: unknown) => void
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = reject
    })
    const rejected = () => rejectAbort(controller.signal.reason)
    controller.signal.addEventListener('abort', rejected, { once: true })
    const timer = setTimeout(
      () => controller.abort(SdkErrorCode.REQUEST_TIMEOUT()),
      timeoutMs,
    )
    try {
      controller.signal.throwIfAborted()
      const result = await Promise.race([
        transport.call<T>(method, args, {
          ...options,
          signal: controller.signal,
        }),
        cancelled,
      ])
      if (method === 'runtime.context') {
        const context = result as ApplicationContext
        if (context?.capabilities) {
          permissions.bind(context.capabilities.includes('device.access'))
        }
      }
      return result
    } catch (error) {
      throw AppSdkError.from(error)
    } finally {
      clearTimeout(timer)
      requests.delete(controller)
      signal?.removeEventListener('abort', abort)
      controller.signal.removeEventListener('abort', rejected)
    }
  }
  async function localSources(request?: RequestOptions): Promise<FilePickerSource[]> {
    try {
      return await call<FilePickerSource[]>('files.localSources', {}, request)
    } catch (error) {
      // Earlier hosts can open a file without advertising individual sources.
      if (error instanceof AppSdkError && ['CAPABILITY_UNAVAILABLE', 'METHOD_UNAVAILABLE'].includes(error.code)) {
        return ['files']
      }
      throw error
    }
  }
  return {
    dock: {
      set: (status: ApplicationDockStatus) => call<void>('dock.set', status),
      clear: () => call<void>('dock.set', {}),
    },
    system: { subscribe: system.subscribe },
    search: { registerPanel: panels.registerPanel },
    settings: { register: settings.register },
    commands: { register: commands.register },
    tasks: {
      onChange(listener: (tasks: ApplicationTask[]) => void) {
        taskListeners.add(listener)
        return () => taskListeners.delete(listener)
      },
      /** Detaching the observer must never cancel the host-owned job. */
      async wait<T = unknown>(id: string): Promise<T> {
        for (;;) {
          let wake!: () => void
          const changed = new Promise<void>((resolve) => {
            wake = resolve
          })
          const listener = (rows: ApplicationTask[]) => {
            const row = rows.find((item) => item.id === id)
            if (!row || (row.status !== 'running' && row.status !== 'queued')) {
              wake()
            }
          }
          taskListeners.add(listener)
          closeListeners.add(wake)
          const timeout = setTimeout(wake, 15000)
          try {
            const task = await call<ApplicationTask<T>>('tasks.get', { id })
            if (task.status === 'completed') {
              return task.result!
            }
            if (task.status === 'failed') {
              throw SdkErrorCode.TASK_FAILED(task.error)
            }
            if (task.status === 'cancelled') {
              throw SdkErrorCode.REQUEST_CANCELLED()
            }
            await changed
          } finally {
            taskListeners.delete(listener)
            closeListeners.delete(wake)
            clearTimeout(timeout)
          }
        }
      },
      upload: (file: File, options?: { operationId: string }) => options
        ? call<string>('tasks.submitOnce', { kind: 'upload', operationId: options.operationId, file })
        : call<string>('tasks.upload', { file }),
      download: (fileId: string, name: string, options?: { operationId: string }) => options
        ? call<string>('tasks.submitOnce', { kind: 'download', operationId: options.operationId, fileId, name })
        : call<string>('tasks.download', { fileId, name }),
      start: (name: string, input: unknown, options?: { operationId: string }) => options
        ? call<string>('tasks.submitOnce', { kind: 'processing', operationId: options.operationId, name, input })
        : call<string>('tasks.start', { name, input }),
      get: <T = unknown>(id: string) => call<ApplicationTask<T>>('tasks.get', { id }),
      list: () => call<ApplicationTask[]>('tasks.list', {}),
      cancel: (id: string) => call<void>('tasks.cancel', { id }),
      retry: (id: string) => call<void>('tasks.retry', { id }),
    },
    auth: {
      getSession: () => call<ApplicationSession>('auth.session', {}),
      async ensureSignedIn() {
        const session = await call<ApplicationSession>('auth.session', {})
        if (session.status !== 'signed_in') {
          throw SdkErrorCode.AUTH_REQUIRED(undefined, 401)
        }
        return session
      },
      onChange(listener: (session: ApplicationSession) => void) {
        if (closed) {
          throw SdkErrorCode.APP_CLOSED()
        }
        authListeners.add(listener)
        return () => {
          authListeners.delete(listener)
        }
      },
    },
    api: {
      mutate<T>(
        path: string,
        method: 'POST' | 'PATCH' | 'DELETE',
        body: unknown,
      ) {
        return call<T>('api.request', { path, method, body, stable: true })
      },
      request<T>(
        path: string,
        input: {
          method?: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'
          body?: unknown
        } = {},
        options?: RequestOptions,
      ) {
        return call<T>('api.request', { path, ...input }, options)
      },
      invoke<T>(method: string, args: unknown, options?: RequestOptions) {
        return call<T>('api.invoke', { method, arguments: args }, options)
      },
    },
    ...workspaceClient(call, (handler) => {
      stateListeners.add(handler)
      return () => {
        stateListeners.delete(handler)
      }
    }),
    images: { process: processImage, dataUrl: imageDataUrl },
    cooperation: {
      async register(receivers: ApplicationReceivers) {
        const registrationId = createApplicationRequestId()
        await call<void>('cooperation.register', { receivers, registrationId })
        return () => call<void>('cooperation.unregister', { registrationId })
      },
      openWith: (input: OpenWithInput, options?: Pick<RequestOptions, 'signal'>) =>
        call<boolean>('cooperation.openWith', input, { ...options, timeoutMs: 120000 }),
    },
    links: { openWith: (url: string) => call<boolean>('links.openWith', { url }, { timeoutMs: 120000 }) },
    incomingShares: { take: () => call<{ id: string, text: string, files: File[], url?: string, action?: SharedAction } | null>('shares.take', {}), acknowledge: (id: string) => call<boolean>('shares.ack', { id }) },
    clipboard: {
      read: () => call<{ text: string, image?: Blob } | null>('clipboard.access', { action: 'read' }, { timeoutMs: 120000 }),
      write: (value: string | Blob) => call<boolean>('clipboard.access', { action: 'write', value }, { timeoutMs: 120000 }),
    },
    actions: {
      list: () => call<CrossApplicationAction[]>('actions.list', {}),
      call: <T = unknown>(input: ApplicationActionCall, options?: Pick<RequestOptions, 'signal'>) => call<T>('actions.call', input, { ...options, timeoutMs: 120_000 }),
    },
    automation: {
      actions: () => call<InstalledApplicationAction[]>('automation.actions', {}),
      saveShortcut: (input: ShortcutTemplateInput) => call<{ id: string, title: string }>('automation.saveShortcut', input, { timeoutMs: 120_000 }),
    },
    device: {
      ...createDeviceClient(call),
      reminders<T = unknown>(action: 'status' | 'sync' | 'enable' | 'exact') {
        return call<T>('device.reminders', { action }, { timeoutMs: 120_000 })
      },
    },
    resources: {
      async setBindings(
        bindings: { appId: string, resourceType: string, resourceId: string }[],
      ) {
        await call('resources.bindings', { bindings })
      },
    },
    files: {
      save: (file: File) => call<boolean>('files.present', { action: 'save', file }, { timeoutMs: 120000 }),
      share: (file: File) => call<boolean>('files.present', { action: 'share', file }, { timeoutMs: 120000 }),
      preview: (file: File) => call<boolean>('files.present', { action: 'preview', file }, { timeoutMs: 120000 }),
      localSources,
      /** A user-selected local File can be previewed or encrypted without any upload. */
      selectLocal: withPickerSources((options: FilePickOptions = {}, request: RequestOptions = {}) => {
        return call<File[]>('files.selectLocal', options, { timeoutMs: 120000, ...request })
      }, transport.nativeFilePicker ? localSources : undefined),
      private: {
        pick(scope: PrivateFileScope, options: FilePickOptions = {}, request: RequestOptions = {}) {
          return call<ApplicationFile[]>('files.private.pick', { scope, options }, { timeoutMs: 120000, ...request })
        },
        async upload(scope: PrivateFileScope, file: Blob & { name?: string }, request: RequestOptions = {}) {
          if (!file.size || file.size > APPLICATION_FILE_MAX_BYTES) {
            throw SdkErrorCode.FILE_SIZE()
          }
          const bytes = new Uint8Array(await file.arrayBuffer())
          let binary = ''
          for (let offset = 0; offset < bytes.length; offset += 32768) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768))
          }
          return call<ApplicationFile>('files.private.upload', { scope, file: { name: file.name || '未命名文件', base64: btoa(binary) } }, { timeoutMs: 120000, ...request })
        },
        async read(id: string, options: { original?: boolean } = {}, request: RequestOptions = {}) {
          const content = await call<ApplicationFileContent>('files.private.read', { id, original: options.original === true }, { timeoutMs: 60000, ...request })
          const bytes = Uint8Array.from(atob(content.base64), (char) => char.charCodeAt(0))
          return { file: content.file, blob: new Blob([bytes], { type: content.file.mimeType }) }
        },
      },
      /** Call from a user gesture. The host picker never exposes the account's entire library. */
      pick(options: FilePickOptions = {}, request: RequestOptions = {}) {
        return call<ApplicationFile[]>('files.pick', options, {
          timeoutMs: 120000,
          ...request,
        })
      },
      async upload(
        file: Blob & { name?: string },
        request: RequestOptions = {},
      ) {
        if (!file.size || file.size > APPLICATION_FILE_MAX_BYTES) {
          throw SdkErrorCode.FILE_SIZE()
        }
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let offset = 0; offset < bytes.length; offset += 32768) {
          binary += String.fromCharCode(
            ...bytes.subarray(offset, offset + 32768),
          )
        }
        return call<ApplicationFile>(
          'files.upload',
          { name: file.name || '未命名文件', base64: btoa(binary) },
          { timeoutMs: 120000, ...request },
        )
      },
      async read(id: string, request: RequestOptions = {}) {
        const content = await call<ApplicationFileContent>(
          'files.read',
          { id },
          { timeoutMs: 60000, ...request },
        )
        const binary = atob(content.base64)
        const bytes = Uint8Array.from(binary, (character) =>
          character.charCodeAt(0))
        return {
          file: content.file,
          blob: new Blob([bytes], { type: content.file.mimeType }),
        }
      },
    },
    updates: {
      getAvailable: () =>
        call<ApplicationUpdateInfo | null>('updates.getAvailable', {}),
      async openMarket() {
        await call('updates.openMarket', {})
      },
      /**
       * Return false or throw for the host fallback. Resolve only after custom UI is visible.
       * Close custom UI when signal aborts (timeout, navigation or session change).
       */
      async registerPrompt(
        show: (
          update: ApplicationUpdateInfo,
          options: { signal: AbortSignal },
        ) => boolean | void | Promise<boolean | void>,
      ) {
        if (updateHandler) {
          throw SdkErrorCode.UPDATE_PROMPT_REGISTERED()
        }
        const handler = { id: createApplicationRequestId(), show }
        updateHandler = handler
        const stop = () => {
          if (updateHandler !== handler) {
            return
          }
          updateAbort?.abort()
          updateHandler = undefined
          if (!closed) {
            void call('updates.presentation', {
              registrationId: handler.id,
              enabled: false,
            }).catch(() => {})
          }
        }
        try {
          await call('updates.presentation', {
            registrationId: handler.id,
            enabled: true,
          })
          return stop
        } catch (error) {
          stop()
          throw error
        }
      },
    },
    capabilities: permissions.capabilities,
    permissions: {
      ...permissions.permissions,
      async list() {
        return (await call<ApplicationContext>('runtime.context', {}))
          .permissions
      },
      async has(permission: string) {
        return (
          await call<ApplicationContext>('runtime.context', {})
        ).permissions.includes(permission)
      },
    },
    database: { open: database.open },
    storage: {
      onChange(listener: (key: string) => void) {
        storageChanges.add(listener)
        return () => storageChanges.delete(listener)
      },
      /** Atomic, most-recent-first list. The host owns bounds and serialization. */
      prepend<T>(key: string, value: T, limit: number) {
        return call<T[]>('storage.prepend', { key, value, limit })
      },
      get<T>(key: string) {
        return call<T | null>('storage.get', { key })
      },
      async set(key: string, value: unknown) {
        await call('storage.set', { key, value })
      },
      async remove(key: string) {
        await call('storage.remove', { key })
      },
    },
    navigation: {
      async back() {
        await call('navigation.back', {})
      },
      async open(params: Record<string, string> = {}) {
        await call('navigation.open', { params })
      },
      /** Only pass stable, non-sensitive navigation identifiers. Null opts this window out. */
      async setRestorePoint(params: Record<string, string> | null, windowTitle?: string, windowState?: Record<string, string>) {
        await call('navigation.setRestorePoint', { params, ...(windowState && { windowState }), ...(windowTitle !== undefined && { windowTitle }) })
      },
      async openWindow(params: Record<string, string> = {}, title = '') {
        await call('navigation.openWindow', { params, title })
      },
    },
    events: {
      async subscribe<T>(
        channel: string,
        args: unknown,
        receive: (value: T) => void,
        options: {
          signal?: AbortSignal
          onError?: (error: AppSdkError) => void
        } = {},
      ) {
        const subscriptionId = createApplicationRequestId()
        let stopped = false
        const stop = () => {
          if (stopped) {
            return
          }
          stopped = true
          options.signal?.removeEventListener('abort', stop)
          subscriptions.delete(subscriptionId)
          if (!closed) {
            void call('events.unsubscribe', { subscriptionId }).catch(() => {})
          }
        }
        subscriptions.set(subscriptionId, {
          receive: receive as (v: unknown) => void,
          error: options.onError,
          stop,
        })
        try {
          await call(
            'events.subscribe',
            { subscriptionId, channel, arguments: args },
            { signal: options.signal },
          )
          if (options.signal?.aborted) {
            stop()
          } else {
            options.signal?.addEventListener('abort', stop, { once: true })
          }
          return stop
        } catch (error) {
          stop()
          throw error
        }
      },
    },
    layout: {
      getSnapshot: () => transport.getLayout?.() ?? null,
      subscribe(listener: (layout: ApplicationLayout | null) => void) {
        if (closed) {
          throw SdkErrorCode.APP_CLOSED()
        }
        layoutListeners.add(listener)
        report(() => listener(transport.getLayout?.() ?? null))
        return () => {
          layoutListeners.delete(listener)
        }
      },
    },
    runtime: {
      onNavigate(listener: (params: Record<string, string>) => void) {
        navigationListeners.add(listener)
        return () => navigationListeners.delete(listener)
      },
      onInteractionCancel(listener: () => void) {
        interactionListeners.add(listener)
        return () => interactionListeners.delete(listener)
      },
      /**
       * The initial context may deliberately be offline. Opt in to rechecking this
       * installation and its grants after the first interactive render.
       */
      getContext: (options?: { online?: boolean }) =>
        call<ApplicationContext>('runtime.context', options?.online === true ? { online: true } : {}),
      async supports(capability: HostMethod) {
        return (
          await call<ApplicationContext>('runtime.context', {})
        ).capabilities.includes(capability)
      },
      onClose(listener: (reason: AppSdkError) => void) {
        if (closed) {
          throw SdkErrorCode.APP_CLOSED()
        }
        closeListeners.add(listener)
        return () => {
          closeListeners.delete(listener)
        }
      },
    },
    dispose,
  }
}

export type { Draft, WorkspaceState } from './workspace.js'

export type {
  ApplicationContext,
  ApplicationLayout,
  ApplicationReceivers,
  ApplicationSession,
  ApplicationTask,
  ApplicationUpdateInfo,
  ApplicationUpdatePrompt,
  HostMethod,
  InstalledApplicationAction,
  OpenWithInput,
  PanelMenu,
  SafeAreaInsets,
  SearchPanel,
  SearchPanelAction,
  SearchPanelNode,
  SearchPanelRequest,
  SharedAction,
  ShortcutTemplateInput,
} from '@t-box/app-contracts'
