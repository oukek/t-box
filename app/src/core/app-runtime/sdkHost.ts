import type {
  ApplicationBridgeEvent,
  ApplicationContext,
  ApplicationSession,
  FilePickOptions,
  HostMethod,
} from '@t-box/app-contracts'
import type { AppTransport, RequestOptions } from '@t-box/app-sdk'
import type { DiagnosticTrace } from '../diagnostics/journal'
import { APP_SDK_VERSION, CALL_APPLICATION_ACTIONS_PERMISSION } from '@t-box/app-contracts'
import { AppSdkError, SdkErrorCode } from '@t-box/app-sdk'
import { watch } from 'vue'
import { applicationModules } from '../../applications/registry'
import { assertAiQuota } from '../../features/billing/quota-availability'
import { applicationMutation } from '../applicationMutation'
import { parseOpenAppArguments } from '../applications'
import { createCommandScope } from '../commands/registry'
import { panelFor, requestPanelClose } from '../desktop/quick/panel'
import { invalidateWindowRestore, restoredWindowState, setWindowRestorePoint, windowCheckpointCommitted } from '../desktop/windows/restorePoints'
import { diagnostics } from '../diagnostics'
import { createDockScope } from '../dock/status'
import { createRequestId } from '../identifiers'
import { applicationActions, saveApplicationShortcut } from '../native-runtime/actions'
import { observeDevicePermissions } from '../native-runtime/adapter'
import { devicePolicy } from '../native-runtime/capabilityStatus'
import { requestDeviceConsent } from '../native-runtime/consent'
import { promptNativeDownload } from '../native-runtime/downloads'
import { deviceHostMethods, deviceScope, handleDeviceCall } from '../native-runtime/host'
import {
  backFromApplication,
  isApplicationActive,
  openApplication,
  openDevicePermissions,
  openMarket,
  openProfile,
} from '../navigation'
import { chatWebSocketUrl, request } from '../network'
import { createPanelScope } from '../search-panels/registry'
import { identity } from '../session'
import { createSettingsScope } from '../settings/registry'
import { observeTasks, taskMethods, taskRequest } from '../tasks/manager'
import { applicationLayout, safeArea } from '../viewport'
import { callApplicationAction } from './applicationActions'
import { appCatalog } from './catalog'
import { databaseAllowed } from './database/access'
import { createDatabaseScope } from './database/store'
import { createSyncScope, wakeSync } from './database/sync'
import { deviceApplicationScope } from './deviceStorage'
import { canOpenMarket } from './entryPoints'
import {
  chooseApplicationFiles,
  decodeApplicationFile,
  privateFileScope,
  readApplicationFile,
  readPrivateApplicationFile,
  uploadApplicationFile,
  uploadPrivateApplicationFile,
} from './files'
import { hasNativeFilePicker, localFileSources, selectLocalFiles } from './fileSelection'
import { abandonOpenWith, ackIncomingShare, assignShare, cancelReceiverChoice, chooseReceiver, incomingShare, invalidateReceiver, takeIncomingShare } from './incomingShares'
import { applicationStorage } from './keyValueStore'
import { savePreferredLinkReceiver } from './linkReceiver'
import { localBaselineContext } from './localApplications'
import { isLocalMethod, resolveLocalLaunch } from './localLaunch'
import { createReceiverScope } from './receiverRegistry'
import { setApplicationBindings } from './resourceBindings'
import { createSystemObservation } from './systemEvents'

import {
  parseApplicationHttpRequest,
  validateApplicationRestPath,
} from './trustedPath'

import { availableUpdate, updatePrompts } from './updatePrompts'
import { presentFileAction } from './workspacePanel'
import { draftOperation, networkState, observeNetwork, probeNetwork } from './workspaceServices'

interface HostOptions {
  trace?: DiagnosticTrace
  hostHandlesTop?: boolean
  appId: string
  windowKey?: string
  trusted?: boolean
  expected?: Pick<
    ApplicationContext,
    'releaseId' | 'generation' | 'subject'
  > & { localOnly?: boolean }
  params?: Record<string, string>
}
const platform = () =>
  window.Capacitor?.isNativePlatform?.()
    ? window.Capacitor.getPlatform?.() || 'web'
    : 'web'
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw SdkErrorCode.INVALID_ARGUMENTS('应用参数无效', 400)
  }
  return value as Record<string, unknown>
}
/** One app-bound host service shared by shell and MessageChannel adapters. */
export function createHostTransport(options: HostOptions): AppTransport {
  const module = applicationModules.find(
    (m) => m.manifest.id === options.appId,
  )
  if (options.trusted && !module) {
    throw SdkErrorCode.APP_NOT_REGISTERED()
  }
  const trace = options.trace ?? diagnostics.open(options.appId).capture()
  const windowKey = options.windowKey ?? options.appId
  const isForeground = () => isApplicationActive(options.appId, windowKey)
  let closed = false
  let epoch = 0
  let bound: ApplicationContext | undefined
  const lifetime = new AbortController()
  let sessionLifetime = new AbortController()
  const updateOwner = {}
  const listeners = new Set<(event: ApplicationBridgeEvent) => void>()
  const subscriptions = new Map<string, () => void>()
  const cancelledSubscriptions = new Set<string>()
  const emit = (event: ApplicationBridgeEvent) => {
    for (const listener of listeners) {
      listener(event)
    }
  }
  const canUseDatabase = (context: ApplicationContext) => databaseAllowed(
    appCatalog.entries.find((item) => item.release.appId === options.appId),
    context,
    !!identity.user,
    !!options.expected?.localOnly,
    appCatalog.stale,
  )
  const canSync = (context: ApplicationContext) => {
    const entry = appCatalog.entries.find((item) => item.release.appId === options.appId)
    return !!identity.user && !!entry && canUseDatabase(context) &&
      (entry.installedRelease ?? entry.release).permissions.includes('storage.sync') &&
      (appCatalog.stale ? entry.localBinding?.sync === true : entry.installation?.grants.includes('storage.sync') === true)
  }
  const sync = createSyncScope()
  const database = createDatabaseScope(options.appId, (data) => emit({ type: 'event', name: 'database.changed', data }))
  const system = createSystemObservation(isForeground, (data) => emit({ type: 'event', name: 'runtime.system', data }), !!panelFor(windowKey))
  const receivers = createReceiverScope(options.appId, windowKey, invalidateReceiver)
  const panels = createPanelScope(windowKey, isForeground, (name, data) => emit({ type: 'event', name, data }))
  const settings = createSettingsScope(options.appId, windowKey, () => !closed && isForeground(), (data) => emit({ type: 'event', name: 'settings.open', data }))
  function revokeSettings() {
    invalidateWindowRestore(options.appId, windowKey)
    settings.clear()
    panels.clear()
    receivers.clear()
    emit({ type: 'event', name: 'search.cleared', data: {} })
    emit({ type: 'event', name: 'settings.cleared', data: {} })
  }
  const dock = createDockScope(windowKey)
  const commands = createCommandScope(windowKey, () => !closed && isForeground() && (!!panelFor(windowKey) || !document.hidden) && !document.querySelector('dialog[open]'), (data) => emit({ type: 'event', name: 'commands.run', data }), () => window.dispatchEvent(new Event('tbox:global-search')))
  const getLayout = () => applicationLayout(options.hostHandlesTop ?? !!options.trusted)
  const stateSnapshot = () => ({ visibility: document.hidden && !panelFor(windowKey) ? 'background' : isForeground() ? 'active' : 'inactive', network: networkState.value })
  let stopTasks: (() => void) | undefined
  let observing = false
  const emitState = () => emit({ type: 'event', name: 'runtime.state', data: stateSnapshot() })
  function startObserving() {
    if (observing) {
      return
    }
    observing = true
    observeNetwork(lifetime.signal)
    const stop = watch([isForeground, networkState], emitState, { flush: 'sync' })
    document.addEventListener('visibilitychange', emitState, { signal: lifetime.signal })
    lifetime.signal.addEventListener('abort', stop, { once: true })
  }
  const stopLayout = watch(safeArea, () => emit({ type: 'event', name: 'runtime.layout', data: getLayout() }))
  const session = (): ApplicationSession => ({
    status: !identity.ready
      ? 'restoring'
      : identity.user
        ? 'signed_in'
        : 'signed_out',
    subject: identity.user ? (bound?.subject ?? null) : null,
    ...(identity.user && bound?.permissions.includes('profile.read')
      ? { profile: { nickname: identity.user.nickname } }
      : {}),
  })
  let stopStorage: (() => void) | undefined
  let stopPermissions: (() => void) | undefined
  const permissionsChanged = () => emit({ type: 'event', name: 'device.permissions.changed', data: {} })
  const stopSubscriptions = () => {
    sync.clear()
    database.clear()
    system.clear()
    stopStorage?.()
    stopStorage = undefined
    stopPermissions?.()
    stopPermissions = undefined
    dock.clear()
    commands.clear()
    settings.clear()
    panels.clear()
    receivers.clear()
    stopTasks?.()
    stopTasks = undefined
    for (const stop of subscriptions.values()) {
      stop()
    }
    subscriptions.clear()
    cancelledSubscriptions.clear()
  }
  const close = (reason?: AppSdkError) => {
    if (closed) {
      return
    }
    closed = true
    if (reason) {
      emit({
        type: 'event',
        name: 'runtime.closed',
        data: {
          code: reason.code,
          message: reason.message,
          status: reason.status,
        },
      })
    }
    stopLayout()
    lifetime.abort()
    epoch++
    stopSubscriptions()
    updatePrompts.unregister(windowKey, updateOwner)
    // eslint-disable-next-line ts/no-use-before-define -- Watchers call close only after registration completes.
    stopIdentity()
    // eslint-disable-next-line ts/no-use-before-define -- Keep watcher registration and teardown order unchanged.
    stopCatalog()
    listeners.clear()
  }
  const stopIdentity = watch(
    [() => identity.token, () => identity.ready, () => identity.user?.id],
    () => {
      const started = ++epoch
      sessionLifetime.abort(SdkErrorCode.SESSION_CHANGED())
      sessionLifetime = new AbortController()
      bound = undefined
      updatePrompts.unregister(windowKey, updateOwner)
      stopSubscriptions()
      emit({
        type: 'event',
        name: 'auth.changed',
        data: identity.user
          ? { status: 'restoring', subject: null }
          : session(),
      })
      if (!options.trusted) {
        close(SdkErrorCode.SESSION_CHANGED('登录状态已改变，请重新打开应用'))
      } else if (identity.user) {
        void binding()
          .then(() => {
            if (!closed && started === epoch) {
              emit({ type: 'event', name: 'auth.changed', data: session() })
            }
          })
          .catch(() => {})
      }
    },
    { flush: options.trusted ? 'post' : 'sync' },
  )
  const currentInstallation = () => appCatalog.entries.find((e) => e.release.appId === options.appId)?.installation
  const grantSnapshot = () => {
    if (appCatalog.stale) {
      return undefined
    }
    const grants = currentInstallation()?.grants
    return grants && JSON.stringify([...new Set(grants)].sort())
  }
  let installationGrants = grantSnapshot()
  // A local fallback may outlive removal. Its old channel cannot publish into a reinstall.
  let settingsExpired = false
  const stopCatalog = watch(
    () => appCatalog.revision,
    () => {
      const expected = options.expected ?? bound
      if (!expected || closed) {
        return
      }
      const installation = currentInstallation()
      const grants = grantSnapshot()
      if (options.expected?.localOnly) {
        if (!appCatalog.stale && installation?.status !== 'active') {
          settingsExpired = true
        }
        if (settingsExpired || (grants !== undefined && installationGrants !== undefined && grants !== installationGrants)) {
          revokeSettings()
        }
        installationGrants = grants ?? installationGrants
        return
      }
      if (
        !installation ||
        installation.status !== 'active' ||
        installation.releaseId !== expected.releaseId ||
        installation.generation !== expected.generation ||
        (installationGrants !== undefined && grants !== undefined && grants !== installationGrants)
      ) {
        invalidateWindowRestore(options.appId, windowKey)
        close(SdkErrorCode.APP_RUNTIME_EXPIRED(undefined, 409))
      }
      installationGrants = grants ?? installationGrants
    },
    { flush: 'sync' },
  )
  function assertEpoch(expectedEpoch: number) {
    if (closed) {
      throw SdkErrorCode.APP_CLOSED()
    }
    if (expectedEpoch !== epoch) {
      throw SdkErrorCode.SESSION_CHANGED()
    }
  }
  const canShowQuota = () => !closed && isForeground()
  function requestSignal(signal?: AbortSignal) {
    return AbortSignal.any([lifetime.signal, sessionLifetime.signal, ...(signal ? [signal] : [])])
  }
  function assertForeground() {
    if (!isForeground()) {
      throw SdkErrorCode.NAVIGATION_DENIED('请先切回发起请求的应用')
    }
  }
  async function inForeground<T>(signal: AbortSignal, action: (signal: AbortSignal) => Promise<T>) {
    assertForeground()
    const foreground = new AbortController()
    const stop = watch(isForeground, (active) => {
      if (!active) {
        foreground.abort(SdkErrorCode.REQUEST_CANCELLED())
      }
    }, { flush: 'sync' })
    const combined = AbortSignal.any([signal, foreground.signal])
    try {
      combined.throwIfAborted()
      const result = await action(combined)
      combined.throwIfAborted()
      return result
    } finally {
      stop()
    }
  }
  async function binding(
    signal?: AbortSignal,
    local = false,
  ): Promise<ApplicationContext> {
    const started = epoch
    assertEpoch(started)
    const currentPlatform = platform()
    const targetPlatform =
      currentPlatform === 'ios' || currentPlatform === 'android'
        ? currentPlatform
        : 'web'
    const cached = local
      ? options.expected?.localOnly
        ? localBaselineContext(options.appId, options.expected, targetPlatform)
        : resolveLocalLaunch(appCatalog.entries, options.appId, targetPlatform)
          ?.context
      : undefined
    if (!identity.user && !(cached && options.expected?.localOnly)) {
      throw SdkErrorCode.AUTH_REQUIRED('此功能需要登录并联网后使用', 401)
    }
    if (!local && options.expected?.localOnly) {
      throw SdkErrorCode.APP_UPDATE_REQUIRED(undefined, 409)
    }
    const context =
      cached ??
      (
        await request<{ data: ApplicationContext }>(
          `/applications/${encodeURIComponent(options.appId)}/context?platform=${platform()}`,
          { signal },
        )
      ).data
    assertEpoch(started)
    const expected = options.expected ?? bound
    if (
      expected &&
      (context.releaseId !== expected.releaseId ||
        context.generation !== expected.generation ||
        context.subject !== expected.subject)
    ) {
      close(
        SdkErrorCode.APP_RUNTIME_EXPIRED(
          '应用版本或安装状态已改变，请重新打开',
          409,
        ),
      )
      throw SdkErrorCode.APP_RUNTIME_EXPIRED('应用版本或安装状态已改变', 409)
    }
    if (
      context.sdkVersion !== APP_SDK_VERSION ||
      context.appId !== options.appId
    ) {
      throw SdkErrorCode.PROTOCOL_MISMATCH()
    }
    const storage =
      options.trusted && module?.sdk?.storage && context.access !== 'local'
    const events = Object.keys(
      context.access === 'local' ? {} : (module?.sdk?.events ?? {}),
    ).filter(
      (channel) =>
        options.trusted || context.permissions.includes(`events.${channel}`),
    )
    bound = {
      ...context,
      access: context.access ?? 'online',
      hostUrl: location.origin + location.pathname,
      supportsAppNavigation: true,
      params: { ...(options.params ?? {}) },
      capabilities: [
        ...new Set([
          ...context.capabilities,
          ...(['search.registerPanel', 'search.unregisterPanel', 'search.respond', 'system.observe', 'settings.register', 'settings.unregister', 'dock.set', 'commands.register', 'commands.unregister', 'commands.shortcut'] as const),
          ...taskMethods(module?.sdk, currentPlatform),
          ...(['workspace.state', 'workspace.check', 'drafts.list', 'drafts.save', 'drafts.remove', 'files.present', 'clipboard.access', 'cooperation.register', 'cooperation.unregister', 'cooperation.openWith', 'links.openWith', 'shares.take', 'shares.ack'] as const),
          'files.selectLocal' as const,
          'files.localSources' as const,
          ...(options.windowKey && !panelFor(windowKey) ? ['navigation.openWindow' as const, 'navigation.setRestorePoint' as const] : []),
          ...deviceHostMethods,
          'automation.actions' as const,
          ...(['actions.list', 'actions.call'] as const),
          ...(platform() === 'ios' ? ['automation.saveShortcut' as const] : []),
          ...(canSync(context) && typeof indexedDB !== 'undefined' ? ['database.sync' as const] : []),
          ...(canUseDatabase(context) && typeof indexedDB !== 'undefined' ? ['database.request' as const] : []),
          ...(storage || (context.capabilities.includes('storage.get') && context.capabilities.includes('storage.set')) ? ['storage.prepend' as const] : []),
          ...(storage
            ? [
                'storage.get' as const,
                'storage.set' as const,
                'storage.remove' as const,
              ]
            : []),
          ...(events.length ||
            context.permissions.some((permission) =>
              /^events\.[a-z][a-z0-9_.-]{0,63}$/.test(permission),
            )
            ? ['events.subscribe' as const, 'events.unsubscribe' as const]
            : []),
        ]),
      ],
    }
    if (!stopStorage && bound.capabilities.includes('storage.get')) {
      const at = epoch
      const store = applicationStorage(options.appId, identity.user?.id, context.subject, module?.sdk?.legacyStorageKeys, () => assertEpoch(at))
      stopStorage = store.subscribe((key) => {
        if (at === epoch && !closed && bound?.capabilities.includes('storage.get')) {
          emit({ type: 'event', name: 'storage.changed', data: { key } })
        }
      })
    }
    if (!stopPermissions) {
      const unlisten = observeDevicePermissions(deviceScope(identity.user?.id, options.appId, context.generation), permissionsChanged, revokeSettings)
      const stopActive = watch(isForeground, permissionsChanged)
      stopPermissions = () => {
        unlisten()
        stopActive()
      }
    }
    return bound
  }
  async function subscribe(
    context: ApplicationContext,
    args: Record<string, unknown>,
  ) {
    const id = args.subscriptionId
    if (
      typeof id !== 'string' ||
      !/^[\w-]{1,80}$/.test(id) ||
      subscriptions.has(id) ||
      subscriptions.size >= 32
    ) {
      throw SdkErrorCode.INVALID_SUBSCRIPTION()
    }
    if (cancelledSubscriptions.delete(id)) {
      return { subscribed: false }
    }
    const channel = typeof args.channel === 'string' ? args.channel : ''
    const registered = module?.sdk?.events?.[channel]
    if (
      !registered &&
      context.permissions.includes(`events.${channel}`) &&
      /^[a-z][a-z0-9_.-]{0,63}$/.test(channel)
    ) {
      const started = epoch
      let stopped = false
      let cursor: string | undefined
      let failures = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      const abort = new AbortController()
      subscriptions.set(id, () => {
        stopped = true
        clearTimeout(timer)
        abort.abort()
      })
      const poll = async () => {
        try {
          assertEpoch(started)
          const result = (
            await request<{ data: { cursor: string, events: unknown[] } }>(
              `/applications/${encodeURIComponent(options.appId)}/events`,
              {
                method: 'POST',
                signal: abort.signal,
                body: JSON.stringify({
                  releaseId: context.releaseId,
                  generation: context.generation,
                  channel,
                  cursor,
                  arguments: args.arguments,
                }),
              },
            )
          ).data
          assertEpoch(started)
          if (!stopped) {
            for (const value of result.events) {
              emit({
                type: 'event',
                name: 'app.event',
                data: { subscriptionId: id, value },
              })
            }
            cursor = result.cursor
            failures = 0
          }
        } catch (error) {
          if (!stopped && !closed) {
            failures++
            const failure = AppSdkError.from(error)
            emit({
              type: 'event',
              name: 'app.event.error',
              data: { subscriptionId: id, error: failure },
            })
            if ([401, 403, 409].includes(failure.status ?? 0)) {
              subscriptions.get(id)?.()
              subscriptions.delete(id)
            }
          }
        } finally {
          if (!stopped && !closed) {
            timer = setTimeout(
              () => {
                void poll()
              },
              Math.min(60_000, 5000 * 2 ** Math.min(failures, 4)),
            )
          }
        }
      }
      void poll()
      return { subscribed: true }
    }
    if (
      !registered ||
      (!options.trusted && !context.permissions.includes(`events.${channel}`))
    ) {
      throw SdkErrorCode.PERMISSION_DENIED(undefined, 403)
    }
    const payload = registered.subscribe(args.arguments)
    const started = epoch
    let stopped = false
    let socket: WebSocket | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const fail = (error: unknown) =>
      emit({
        type: 'event',
        name: 'app.event.error',
        data: {
          subscriptionId: id,
          error: {
            code: AppSdkError.from(error).code,
            message: AppSdkError.from(error).message,
            status: AppSdkError.from(error).status,
          },
        },
      })
    const stop = () => {
      stopped = true
      clearTimeout(timer)
      socket?.close()
    }
    subscriptions.set(id, stop)
    const connect = async () => {
      if (stopped || closed) {
        return
      }
      try {
        assertEpoch(started)
        await binding()
        if (stopped || closed) {
          return
        }
        const token = identity.token
        socket = new WebSocket(chatWebSocketUrl(registered.path))
        const active = socket
        active.onopen = () => {
          if (stopped || started !== epoch || token !== identity.token) {
            active.close()
            return
          }
          active.send(JSON.stringify({ type: 'authenticate', token }))
        }
        active.onmessage = (event) => {
          if (stopped || closed || started !== epoch) {
            return
          }
          try {
            const value = JSON.parse(event.data)
            if (value.type === 'ready') {
              active.send(JSON.stringify(payload))
            } else if (value.type === 'error') {
              fail(
                AppSdkError.from(
                  { code: value.code, message: '应用事件订阅失败' },
                  SdkErrorCode.EVENT_FAILED(),
                ),
              )
            } else {
              emit({
                type: 'event',
                name: 'app.event',
                data: { subscriptionId: id, value },
              })
            }
          } catch (error) {
            fail(error)
          }
        }
        active.onclose = (event) => {
          if (stopped || closed || started !== epoch) {
            return
          }
          if (event.code === 1008) {
            fail(SdkErrorCode.EVENT_AUTH_FAILED())
            stop()
            subscriptions.delete(id)
          } else {
            timer = setTimeout(() => void connect(), 3000)
          }
        }
      } catch (error) {
        if (stopped || closed) {
          return
        }
        fail(error)
        const code = AppSdkError.from(error).code
        if (
          [
            'AUTH_REQUIRED',
            'APP_NOT_INSTALLED',
            'APP_RUNTIME_EXPIRED',
            'SESSION_CHANGED',
          ].includes(code)
        ) {
          stop()
          subscriptions.delete(id)
        } else {
          timer = setTimeout(() => void connect(), 3000)
        }
      }
    }
    void connect()
    return { subscribed: true }
  }
  const transport: AppTransport = {
    getLayout,
    nativeFilePicker: hasNativeFilePicker(),
    listen(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: () => close(),
    async call<T>(
      method: HostMethod,
      args: unknown,
      callOptions: RequestOptions = {},
    ): Promise<T> {
      const started = epoch
      assertEpoch(started)
      const timeoutMs = callOptions.timeoutMs ?? 15000
      if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
        throw SdkErrorCode.INVALID_TIMEOUT()
      }
      if (method === 'files.localSources') {
        if (Object.keys(object(args)).length) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        const sources = await localFileSources()
        assertEpoch(started)
        return sources as T
      }
      if (method === 'files.selectLocal') {
        const files = await inForeground(requestSignal(callOptions.signal), (signal) => selectLocalFiles(args as FilePickOptions, signal))
        assertEpoch(started)
        return files as T
      }
      if (method === 'auth.session' && !identity.user) {
        return session() as T
      }
      if (method === 'automation.saveShortcut' && promptNativeDownload('快捷指令', 'ios')) {
        throw SdkErrorCode.DEVICE_UNSUPPORTED('快捷指令需下载 iOS App 后使用')
      }
      if (method === 'device.reminders' && module?.sdk?.reminders) {
        const action = object(args)
        if (Object.keys(action).some((key) => key !== 'action')) {
          throw SdkErrorCode.INVALID_ARGUMENTS('提醒操作无效')
        }
        const requiresMobile = action.action === 'exact' || (action.action === 'enable' && !window.__TBOX_DESKTOP_KEY__)
        if (requiresMobile && promptNativeDownload(action.action === 'exact' ? '系统精确提醒' : '后台系统通知')) {
          throw SdkErrorCode.DEVICE_UNSUPPORTED('后台系统通知需下载 App 后使用，网页前台提醒仍可使用')
        }
      }
      // A local launch never waits for the backend. An explicit revalidation
      // goes through exactly the same account/version checks as an API call.
      const local = isLocalMethod(method) && !(method === 'runtime.context' && object(args).online === true)
      if (!local && !identity.user) {
        throw SdkErrorCode.AUTH_REQUIRED('此功能需要登录并联网后使用', 401)
      }
      if (!local && !navigator.onLine) {
        throw SdkErrorCode.NETWORK_REQUIRED()
      }
      // Status belongs to the live channel. Avoid re-fetching context and
      // reordering frequent progress updates once the handshake has bound it.
      const context = (method === 'dock.set' || method === 'navigation.setRestorePoint' || method === 'system.observe' || method.startsWith('settings.') || method.startsWith('search.')) && bound
        ? bound
        : await binding(callOptions.signal, local || method.startsWith('automation.'))
      assertEpoch(started)
      if (!context.capabilities.includes(method)) {
        throw SdkErrorCode.CAPABILITY_UNAVAILABLE(undefined, 403)
      }
      const a = object(args)
      let value: unknown
      if (method === 'system.observe') {
        callOptions.signal?.throwIfAborted()
        value = system.request(a)
      } else if (method === 'dock.set') {
        dock.set(a)
      } else if (method.startsWith('search.')) {
        callOptions.signal?.throwIfAborted()
        if (settingsExpired) {
          throw SdkErrorCode.APP_RUNTIME_EXPIRED()
        }
        panels.request(context, method, a)
      } else if (method.startsWith('settings.')) {
        callOptions.signal?.throwIfAborted()
        if (settingsExpired && method === 'settings.register') {
          throw SdkErrorCode.APP_RUNTIME_EXPIRED()
        }
        settings.request(method, a)
      } else if (method.startsWith('commands.')) {
        value = commands.request(method, a)
      } else if (method === 'workspace.state' || method === 'workspace.check') {
        startObserving()
        if (method === 'workspace.check') {
          await probeNetwork()
        }
        value = stateSnapshot()
      } else if (method.startsWith('drafts.')) {
        value = await draftOperation(options.appId + '.' + deviceApplicationScope(options.appId, identity.user?.id, context.subject), method, a, () => assertEpoch(started))
      } else if (method === 'files.present' || method === 'clipboard.access') {
        value = await inForeground(requestSignal(callOptions.signal), (signal) => presentFileAction(
          method,
          a,
          module?.manifest.name ?? options.appId,
          signal,
          () => {
            assertEpoch(started)
            signal.throwIfAborted()
          },
          windowKey,
        ))
      } else if (method === 'cooperation.register' || method === 'cooperation.unregister') {
        callOptions.signal?.throwIfAborted()
        const entry = appCatalog.entries.find((row) => row.release.appId === options.appId)
        if (method === 'cooperation.register' && (options.expected?.localOnly || appCatalog.stale || appCatalog.verifiedAccount !== identity.user?.id ||
          entry?.installation?.releaseId !== context.releaseId || entry.installation.generation !== context.generation)) {
          throw SdkErrorCode.APP_RUNTIME_EXPIRED()
        }
        receivers.request(method, a, entry)
      } else if (method === 'links.openWith' || method === 'cooperation.openWith') {
        if (method === 'links.openWith' && Object.keys(a).some((key) => key !== 'url')) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        const owner = identity.user?.id
        if (appCatalog.stale || appCatalog.verifiedAccount !== owner || options.expected?.localOnly) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE('请先联网确认当前账号的应用权限')
        }
        if (a.action !== undefined) {
          const source = appCatalog.entries.find((row) => row.release.appId === options.appId)
          if (source?.localOnly || source?.installation?.status !== 'active' || source.installation.releaseId !== context.releaseId ||
            source.installation.generation !== context.generation || !source.installation.grants.includes(CALL_APPLICATION_ACTIONS_PERMISSION) ||
            !(source.installedRelease ?? source.release).permissions.includes(CALL_APPLICATION_ACTIONS_PERMISSION)) {
            throw SdkErrorCode.CAPABILITY_UNAVAILABLE('此应用未获准调用其他应用的动作', 403)
          }
        }
        let choiceId: string | undefined
        try {
          const selection = await inForeground(requestSignal(callOptions.signal), (signal) => {
            const choice = chooseReceiver(a, signal, method === 'cooperation.openWith' ? options.appId : undefined)
            choiceId = choice.id
            return choice.selection
          })
          assertEpoch(started)
          value = false
          if (selection) {
            const entry = appCatalog.entries.find(({ release }) => release.appId === selection.appId)
            if (appCatalog.stale || appCatalog.verifiedAccount !== owner || incomingShare.value?.id !== choiceId || !assignShare(entry, owner, selection.target)) {
              throw SdkErrorCode.CAPABILITY_UNAVAILABLE('此应用已无法接收此内容，请重新选择')
            }
            const receiverWindow = selection.target?.windowKey ?? selection.appId
            try {
              await openApplication({ appId: selection.appId, params: { incomingShare: '1' } }, { windowKey: receiverWindow })
              assertEpoch(started)
              if (selection.remember) {
                savePreferredLinkReceiver(owner, selection.appId)
              }
              value = true
            } catch (error) {
              abandonOpenWith(selection.appId, receiverWindow)
              throw error
            }
          }
        } finally {
          if (choiceId) {
            cancelReceiverChoice(choiceId)
          }
        }
      } else if (method === 'shares.take' || method === 'shares.ack') {
        if (appCatalog.stale || appCatalog.verifiedAccount !== identity.user?.id || options.expected?.localOnly) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE('请先联网确认接收权限')
        }
        if (!isForeground()) {
          throw SdkErrorCode.NAVIGATION_DENIED('请切换到接收窗口后再领取内容')
        }
        const entry = appCatalog.entries.find(({ release }) => release.appId === options.appId)
        value = method === 'shares.ack'
          ? await ackIncomingShare(entry, identity.user?.id, a.id, windowKey)
          : takeIncomingShare(entry, identity.user?.id, windowKey)
      } else if (deviceHostMethods.includes(method)) {
        const owner = identity.user?.id
        const entry = appCatalog.entries.find((row) => row.release.appId === options.appId)
        const release = entry?.installedRelease ?? entry?.release
        const bundled = module?.sdk?.deviceCapabilities ?? []
        const policy = devicePolicy(entry, appCatalog.stale, bundled, context.access === 'local' ? [] : context.permissions)
        value = await handleDeviceCall({
          method,
          args,
          context,
          owner,
          name: release?.manifest.name || module?.manifest.name || options.appId,
          policy,
          foreground: isForeground,
          openSettings: openDevicePermissions,
          changed: permissionsChanged,
          requestId: callOptions.idempotencyKey || createRequestId(),
          signal: requestSignal(callOptions.signal),
          assertCurrent: () => assertEpoch(started),
          assertForeground,
          async consent(name, capabilities, signal) {
            const granted = await inForeground(requestSignal(signal), (activeSignal) => requestDeviceConsent(name, capabilities, activeSignal))
            if (!granted && !closed && method !== 'device.invoke') {
              trace.record('denied', { method })
            }
            return granted
          },
        })
      } else if (method.startsWith('tasks.')) {
        if (!['tasks.get', 'tasks.list'].includes(method)) {
          assertForeground()
        }
        stopTasks ??= observeTasks(context, (items) => emit({ type: 'event', name: 'tasks.changed', data: items }))
        value = await taskRequest(context, module?.sdk, method, a)
      } else if (method === 'actions.list' || method === 'actions.call') {
        value = await inForeground(requestSignal(callOptions.signal), (signal) => callApplicationAction(context, method, a, signal, () => assertEpoch(started)))
      } else if (method === 'automation.actions') {
        if (Object.keys(a).length) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        value = await applicationActions(options.appId)
      } else if (method === 'automation.saveShortcut') {
        value = await saveApplicationShortcut(context, args, AbortSignal.any([lifetime.signal, ...(callOptions.signal ? [callOptions.signal] : [])]), () => assertEpoch(started))
      } else if (method === 'runtime.context') {
        const fields = options.windowKey && restoredWindowState(options.appId, windowKey, context.releaseId)
        value = fields ? { ...context, windowState: fields } : context
      } else if (method === 'updates.getAvailable') {
        value = availableUpdate(
          appCatalog.entries.find(
            (entry) => entry.release.appId === options.appId,
          ),
        )
      } else if (method === 'updates.openMarket') {
        if (appCatalog.stale || appCatalog.verifiedAccount !== identity.user?.id || options.expected?.localOnly) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE('请先联网确认接收权限')
        }
        if (!isForeground()) {
          throw SdkErrorCode.NAVIGATION_DENIED('请切换到接收窗口后再领取内容')
        }
        if (!canOpenMarket(options.appId)) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE('应用市场当前不可用')
        }
        // Cross-origin frames need a delivery turn before navigation tears down their MessageChannel.
        setTimeout(() => {
          if (!closed && isForeground()) {
            void openMarket(options.appId).catch(() => {})
          }
        }, 50)
      } else if (method === 'updates.presentation') {
        if (
          typeof a.registrationId !== 'string' ||
          !/^[\w-]{1,80}$/.test(a.registrationId) ||
          typeof a.enabled !== 'boolean'
        ) {
          throw SdkErrorCode.INVALID_ARGUMENTS('更新提示注册无效')
        }
        if (a.enabled) {
          if (context.updatePrompt?.mode !== 'custom') {
            throw SdkErrorCode.CUSTOM_UPDATE_PROMPT_DISABLED()
          }
          updatePrompts.register(
            windowKey,
            updateOwner,
            a.registrationId,
            (data) => emit({ type: 'event', name: 'runtime.update', data }),
          )
        } else {
          updatePrompts.unregister(
            windowKey,
            updateOwner,
            a.registrationId,
          )
        }
      } else if (method === 'updates.respond') {
        if (typeof a.promptId !== 'string' || typeof a.shown !== 'boolean') {
          throw SdkErrorCode.INVALID_ARGUMENTS('更新提示确认无效')
        }
        value = updatePrompts.respond(
          windowKey,
          updateOwner,
          a.promptId,
          a.shown,
        )
      } else if (method === 'auth.session') {
        value = session()
      } else if (method === 'resources.bindings') {
        setApplicationBindings(options.appId, a.bindings)
      } else if (
        method === 'files.private.pick' ||
        method === 'files.private.upload'
      ) {
        if (
          Object.keys(a).some(
            (key) =>
              ![
                'scope',
                method === 'files.private.pick' ? 'options' : 'file',
              ].includes(key),
          )
        ) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        if (
          method === 'files.private.upload' &&
          (!a.file || typeof a.file !== 'object' || Array.isArray(a.file))
        ) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        const scope = privateFileScope(a.scope)
        const signal = callOptions.signal
          ? AbortSignal.any([lifetime.signal, callOptions.signal])
          : lifetime.signal
        const files =
          method === 'files.private.pick'
            ? await inForeground(signal, (activeSignal) => chooseApplicationFiles((a.options || {}) as FilePickOptions, activeSignal))
            : [decodeApplicationFile(a.file as Record<string, unknown>)]
        assertEpoch(started)
        const uploaded = []
        for (const file of files) {
          assertEpoch(started)
          signal.throwIfAborted()
          uploaded.push(
            await uploadPrivateApplicationFile(
              options.appId,
              scope,
              file,
              signal,
            ),
          )
        }
        value = method === 'files.private.pick' ? uploaded : uploaded[0]
      } else if (method === 'files.private.read') {
        if (Object.keys(a).some((key) => !['id', 'original'].includes(key))) {
          throw SdkErrorCode.INVALID_ARGUMENTS()
        }
        value = await readPrivateApplicationFile(
          options.appId,
          a.id,
          a.original,
          callOptions.signal,
        )
      } else if (method === 'files.pick' || method === 'files.upload') {
        const signal = callOptions.signal
          ? AbortSignal.any([lifetime.signal, callOptions.signal])
          : lifetime.signal
        const files =
          method === 'files.pick'
            ? await inForeground(signal, (activeSignal) => chooseApplicationFiles(a, activeSignal))
            : [decodeApplicationFile(a)]
        assertEpoch(started)
        const uploaded = []
        for (const file of files) {
          assertEpoch(started)
          signal.throwIfAborted()
          uploaded.push(
            await uploadApplicationFile(options.appId, file, signal),
          )
        }
        value = method === 'files.pick' ? uploaded : uploaded[0]
      } else if (method === 'files.read') {
        if (Object.keys(a).some((key) => key !== 'id')) {
          throw SdkErrorCode.INVALID_ARGUMENTS('文件读取参数无效')
        }
        value = await readApplicationFile(
          options.appId,
          a.id,
          callOptions.signal,
        )
      } else if (method === 'device.reminders') {
        if (
          Object.keys(a).some((k) => k !== 'action') ||
          !module?.sdk?.reminders
        ) {
          throw SdkErrorCode.INVALID_ARGUMENTS('提醒操作无效')
        }
        value = await module.sdk.reminders(a.action)
      } else if (method === 'api.request') {
        const http = parseApplicationHttpRequest(
          module?.sdk?.restPrefixes || [],
          a,
        )
        if (http.stable === true) {
          value = await applicationMutation(
            http.path,
            http.method as 'POST' | 'PATCH' | 'DELETE',
            http.body,
          )
        } else {
          value = await request(http.path, {
            method: http.method || 'GET',
            ...(http.body === undefined
              ? {}
              : { body: JSON.stringify(http.body) }),
            signal: requestSignal(callOptions.signal),
            canShowQuota,
            timeoutMs,
            redirect: 'error',
            headers: {
              'Idempotency-Key':
                callOptions.idempotencyKey || createRequestId(),
            },
          })
        }
      } else if (method === 'api.invoke') {
        if (platform() === 'ios' && typeof a.method === 'string' && applicationModules.find((module) => module.manifest.id === options.appId)?.sdk?.methodCapabilities?.[a.method] === 'ai') {
          throw SdkErrorCode.PERMISSION_DENIED('此平台暂不支持该功能', 403)
        }
        if (typeof a.method === 'string' && module?.sdk?.methodCapabilities?.[a.method] === 'ai') {
          await assertAiQuota(canShowQuota)
        }
        if (typeof a.method !== 'string') {
          throw SdkErrorCode.INVALID_ARGUMENTS('应用方法无效')
        }
        value = (
          await request<{ data: unknown }>(
            `/applications/${encodeURIComponent(options.appId)}/invoke`,
            {
              method: 'POST',
              signal: requestSignal(callOptions.signal),
              canShowQuota,
              timeoutMs,
              headers: {
                'Idempotency-Key':
                  callOptions.idempotencyKey || createRequestId(),
              },
              body: JSON.stringify({
                releaseId: context.releaseId,
                generation: context.generation,
                method: a.method,
                arguments: a.arguments,
              }),
            },
          )
        ).data
      } else if (method === 'database.sync') {
        const userId = identity.user?.id
        if (!userId) {
          throw SdkErrorCode.AUTH_REQUIRED()
        }
        const allowed = () => !closed && started === epoch && identity.user?.id === userId && canSync(context)
        value = await sync.request({ userId, appId: options.appId, subject: context.subject, generation: context.generation, releaseId: context.releaseId, allowed }, a)
      } else if (method === 'database.request') {
        const userId = identity.user?.id
        const allowed = () => !closed && started === epoch && identity.user?.id === userId && canUseDatabase(context)
        value = await database.request(userId, a, requestSignal(callOptions.signal), allowed, canSync(context) ? context.generation : undefined)
        if (userId && (a.op === 'write' || a.op === 'commit')) {
          wakeSync(userId, options.appId, a.name)
        }
      } else if (method.startsWith('storage.')) {
        const store = applicationStorage(options.appId, identity.user?.id, context.subject, module?.sdk?.legacyStorageKeys, () => assertEpoch(started))
        const key = a.key as string
        if (method === 'storage.get') {
          value = await store.get(key)
        } else if (method === 'storage.prepend') {
          value = await store.prepend(key, a.value, a.limit as number)
        } else if (method === 'storage.remove') {
          await store.remove(key)
        } else {
          await store.set(key, a.value)
        }
      } else if (method === 'events.subscribe') {
        value = await subscribe(context, a)
      } else if (method === 'events.unsubscribe') {
        const id = String(a.subscriptionId)
        subscriptions.get(id)?.()
        subscriptions.delete(id)
        if (cancelledSubscriptions.size >= 128) {
          cancelledSubscriptions.delete(
            cancelledSubscriptions.values().next().value!,
          )
        }
        cancelledSubscriptions.add(id)
      } else if (method === 'navigation.open') {
        const params = object(a.params)
        // Trusted app adapters interpret their existing login intents without granting cross-app navigation.
        const requestsLogin = !identity.user && applicationModules.find((module) => module.manifest.id === options.appId)?.sdk?.loginIntent?.(params)
        if (!isForeground()) {
          throw SdkErrorCode.NAVIGATION_DENIED('只有当前应用可以发起导航')
        }
        const quick = panelFor(windowKey)
        if (quick && !requestsLogin) {
          const route = parseOpenAppArguments({ appId: options.appId, params })
          quick.params = route.params ?? {}
          quick.revision++
          value = route
        } else if (requestsLogin) {
          value = await openProfile()
        } else {
          value = await openApplication({ appId: options.appId, params }, { windowKey })
        }
      } else if (method === 'navigation.setRestorePoint') {
        if (!options.windowKey || !setWindowRestorePoint(options.appId, windowKey, a.params, a.windowTitle, a.windowState, context.releaseId)) {
          throw SdkErrorCode.INVALID_ARGUMENTS('窗口恢复参数无效')
        }
        if (a.windowState !== undefined && !await windowCheckpointCommitted()) {
          throw SdkErrorCode.INVALID_STORAGE_VALUE('无法保存窗口恢复状态')
        }
      } else if (method === 'navigation.openWindow') {
        if (!options.windowKey) {
          throw SdkErrorCode.CAPABILITY_UNAVAILABLE()
        }
        if (!isForeground()) {
          throw SdkErrorCode.NAVIGATION_DENIED('只有当前窗口可以打开新窗口')
        }
        const params = object(a.params)
        if (Object.hasOwn(params, 'incomingShare') || typeof a.title !== 'string' || a.title.length > 120) {
          throw SdkErrorCode.INVALID_ARGUMENTS('窗口参数无效')
        }
        value = await openApplication({ appId: options.appId, params }, { newWindowTitle: a.title.trim() || module?.manifest.name || options.appId })
      } else if (method === 'navigation.back') {
        if (!isForeground()) {
          throw SdkErrorCode.NAVIGATION_DENIED('只有当前应用可以返回')
        }
        // Allow the reply to reach the cross-origin frame before disposing its pending back request.
        setTimeout(() => {
          if (panelFor(windowKey)) {
            requestPanelClose(windowKey)
          } else if (isForeground()) {
            backFromApplication()
          }
        }, 50)
      }
      assertEpoch(started)
      return value as T
    },
  }
  return {
    ...transport,
    async call<T>(method: HostMethod, args: unknown, options?: RequestOptions) {
      try {
        return await transport.call<T>(method, args, options)
      } catch (error) {
        if (!closed) {
          trace.record('sdk', { method, error })
        }
        throw error
      }
    },
  }
}

/** Explicit compatibility boundary for trusted first-party REST clients. */
export async function trustedApplicationRequest<T>(
  appId: string,
  path: string,
  options: RequestInit = {},
  mutation?: {
    method: 'POST' | 'PATCH' | 'DELETE'
    body: unknown
  },
): Promise<T> {
  const module = applicationModules.find((m) => m.manifest.id === appId)
  validateApplicationRestPath(module?.sdk?.restPrefixes ?? [], path)
  const token = identity.token
  const context = (
    await request<{ data: ApplicationContext }>(
      `/applications/${appId}/context?platform=${platform()}`,
      { signal: options.signal },
    )
  ).data
  if (identity.token !== token) {
    throw SdkErrorCode.SESSION_CHANGED('登录状态已改变')
  }
  if (context.runtime !== 'shell') {
    throw SdkErrorCode.TRUSTED_RUNTIME_REQUIRED()
  }
  const result = mutation
    ? await applicationMutation<T>(path, mutation.method, mutation.body)
    : await request<T>(path, options)
  if (identity.token !== token) {
    throw SdkErrorCode.SESSION_CHANGED('登录状态已改变')
  }
  return result
}
