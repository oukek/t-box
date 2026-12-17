import type {
  BridgeRequest,
  RuntimeDescriptor,
} from '@t-box/app-contracts'
import type { DiagnosticTrace } from '../diagnostics/journal'
import type { RuntimeContainer, RuntimeObserver } from './containers/runtime'
import {
  APP_PROTOCOL,
  APP_SDK_VERSION,
  createApplicationRequestId,
} from '@t-box/app-contracts'
import { AppSdkError, SdkErrorCode } from '@t-box/app-sdk'
import { watch } from 'vue'
import { ErrorCode } from '../../error-codes.js'
import { isApplicationActive, navigation } from '../navigation'
import { request } from '../network'
import { isNativeIos } from '../platform'
import { identity } from '../session'
import { windowStatusColors } from '../statusBar'
import { hasWindowBar } from '../viewport'
import { appCatalog } from './catalog'
import { runtimeRequests } from './containers/requests'
import { runtimeLifetime } from './containers/runtime'
import { hasNativeFilePicker } from './fileSelection'
import { localBaselineLaunch } from './localApplications'
import { resolveLocalLaunch } from './localLaunch'
import { createHostTransport } from './sdkHost'

export interface AppConnection {
  resources?: import('./windowResources').ResourceClient
  prepareSystemUpdate?(): Promise<unknown>
  readonly appNavigation: boolean
  readonly persistentNavigation: boolean
  invoke(name: string, args: unknown): Promise<unknown>
  close(): void
  cancelInteractions(): void
  navigate(params: Record<string, string>): void
}
// Vite may replace the module while an iframe remains mounted. Keep its live channel
// available to the new tool dispatcher instead of creating a second empty registry.
const connections: Map<
  string,
  { appId: string, promise: Promise<AppConnection>, readonly ready: boolean, close(): void }
> = import.meta.hot?.data.connections ?? new Map()
if (import.meta.hot) {
  import.meta.hot.data.connections = connections
}
export async function descriptor(appId: string, options: { online?: boolean } = {}) {
  const platform = window.Capacitor?.isNativePlatform?.()
    ? window.Capacitor.getPlatform?.()
    : 'web'
  const targetPlatform = platform === 'android' || platform === 'ios' ? platform : 'web'
  const baseline = !options.online ? localBaselineLaunch(appId, targetPlatform, identity.user?.id, appCatalog.entries)?.descriptor : undefined
  let local = !options.online ? resolveLocalLaunch(appCatalog.entries, appId, targetPlatform)?.descriptor : undefined
  if (baseline && targetPlatform !== 'web') {
    // Shipped tools open immediately. A different account-installed version is used only after its local files exist.
    const { AppResources } = await import('@t-box/capacitor-app-resources')
    const digest = local?.integrity?.slice(7)
    if (!local || !digest || /^0{64}$/.test(digest) || !(await AppResources.has({ appId, digest })).ready) {
      local = baseline
    }
  }
  local ||= baseline
  if (!local && !options.online && import.meta.env.PROD && window.__TBOX_DESKTOP_KEY__) {
    throw SdkErrorCode.NETWORK_REQUIRED('此设备还没有当前账号的安装信息，请联网同步应用市场后再打开')
  }
  const result = local
    ? { data: local }
    : await request<{ data: RuntimeDescriptor }>(
        `/applications/${encodeURIComponent(appId)}/runtime?platform=${platform || 'web'}`,
      )
  const entry = new URL(result.data.entryUrl)
  if (
    result.data.protocol !== APP_PROTOCOL ||
    result.data.appId !== appId ||
    entry.origin !== result.data.origin ||
    !['http:', 'https:'].includes(entry.protocol) ||
    entry.username ||
    entry.password
  ) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RUNTIME()
  }
  // Local Vite live reload follows the host's LAN address. Packaged production always uses the registered HTTPS origin.
  if (
    import.meta.env.DEV &&
      new URL(result.data.entryUrl).hostname === 'localhost'
  ) {
    const url = new URL(result.data.entryUrl)
    url.hostname = location.hostname
    result.data.entryUrl = url.href
    result.data.origin = url.origin
  }
  if (result.data.origin === location.origin) {
    throw ErrorCode.INTERNAL_APPLICATION_ORIGIN_REQUIRED()
  }
  return result.data
}
export function connectRuntime(
  container: RuntimeContainer,
  runtime: RuntimeDescriptor,
  params: Record<string, string>,
  windowKey: string,
  options: {
    initializeStorage?: (runtime: RuntimeDescriptor) => Promise<void>
    onInvalidated?: (error: AppSdkError, reason: 'access' | 'lost') => void
    trace?: DiagnosticTrace
    observer?: RuntimeObserver
  } = {},
) {
  const { initializeStorage, onInvalidated, trace, observer } = options
  connections.get(windowKey)?.close()
  const endpoint = container.transport
  const lifetime = runtimeLifetime(endpoint, observer)
  const nonce = createApplicationRequestId()
  const userId = identity.user?.id
  const pending = new Map<
    string,
    {
      resolve(v: unknown): void
      reject(e: Error): void
      validateTool: boolean
      timer: ReturnType<typeof setTimeout>
    }
  >()
  const embeddedWindow = container.embedded
  const stopWatchingBar = watch(hasWindowBar, (visible) => {
    if (embeddedWindow) {
      endpoint.send({ type: 'windowBar', visible })
    }
  })
  const stopWatchingWindow = watch(() => isApplicationActive(runtime.appId, windowKey), (active) => {
    endpoint.send({ type: 'windowActive', active })
  }, { flush: 'sync' })
  let closed = false
  const ready = () => lifetime.phase === 'running' || lifetime.phase === 'sleeping'
  let resolveReady!: (connection: AppConnection) => void
  let rejectReady!: (error: Error) => void
  const promise = new Promise<AppConnection>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // A failed load can reject before an AI tool waits for it. The page still displays the actual error.
  void promise.catch(() => {})
  const currentParams = { ...params }
  const transport = createHostTransport({
    trace,
    appId: runtime.appId,
    windowKey,
    expected: runtime,
    hostHandlesTop: embeddedWindow,
    params: currentParams,
  })
  const requests = runtimeRequests(
    transport,
    endpoint,
    () => !closed && identity.user?.id === userId,
    initializeStorage && (() => initializeStorage(runtime)),
  )
  const stopEvents = transport.listen((event) => {
    if (!closed) {
      // Hand focus back to the foreground frame before it focuses a command target.
      if (event.name === 'commands.run') {
        container.focus()
      }
      endpoint.send(event)
    }
    if (event.name === 'runtime.closed') {
      const error = AppSdkError.from(event.data)
      close(error.message, error.code)
      onInvalidated?.(error, 'access')
    }
  })
  const sdkDeadline = () => setTimeout(close, 15000, '应用连接超时：页面未完成 SDK 初始化，请检查应用控制台和资源是否正常加载')
  let timer = container.documentCommitted
    ? setTimeout(close, 30000, '原生应用页面加载超时')
    : sdkDeadline()
  void container.documentCommitted?.then(() => {
    if (!closed && !ready()) {
      clearTimeout(timer)
      timer = sdkDeadline()
    }
  })
  function close(reason = '应用已关闭', notifiedCode?: string) {
    if (closed) {
      return
    }
    closed = true
    lifetime.stop()
    requests.stop()
    stopWatchingBar()
    stopWatchingWindow()
    clearTimeout(timer)
    if (!notifiedCode) {
      endpoint.send({
        type: 'event',
        name: 'runtime.closed',
        data: { code: 'APP_CLOSED', message: reason },
      })
    }
    stopEvents()
    transport.close()
    endpoint.close(notifiedCode === 'SESSION_CHANGED' || notifiedCode === 'APP_RUNTIME_EXPIRED')
    rejectReady(ErrorCode.INTERNAL_APPLICATION_EXECUTION_FAILED(reason))
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(ErrorCode.INTERNAL_APPLICATION_EXECUTION_FAILED(reason))
    }
    pending.clear()
    if (connections.get(windowKey)?.promise === promise) {
      windowStatusColors.delete(windowKey)
      connections.delete(windowKey)
    }
  }
  const current = async () => {
    if (closed || identity.user?.id !== userId) {
      throw ErrorCode.INTERNAL_APPLICATION_SESSION_ENDED()
    }
    if (!navigator.onLine) {
      throw SdkErrorCode.NETWORK_REQUIRED()
    }
    const latest = await descriptor(runtime.appId, { online: true })
    if (closed || identity.user?.id !== userId) {
      throw ErrorCode.INTERNAL_APPLICATION_SESSION_ENDED()
    }
    if (
      latest.releaseId !== runtime.releaseId ||
      latest.generation !== runtime.generation
    ) {
      close('应用安装状态已改变')
      throw ErrorCode.INTERNAL_APPLICATION_REOPEN_REQUIRED()
    }
  }
  async function receive(message: unknown) {
    if (!message || typeof message !== 'object') {
      return
    }
    const data = message as Record<string, unknown>
    if (closed || identity.user?.id !== userId) {
      return
    }
    if (data.type === 'alive') {
      lifetime.alive(data.id)
      return
    }
    if (data.type === 'statusBackground') {
      if (ready() && embeddedWindow && typeof data.color === 'string' && /^#[0-9a-f]{6}$/i.test(data.color)) {
        windowStatusColors.set(windowKey, data.color)
      }
      return
    }
    if (data.type === 'ready') {
      if (
        ready() ||
        data.nonce !== nonce ||
        (data.appNavigation !== undefined &&
          typeof data.appNavigation !== 'boolean') ||
          !Array.isArray(data.tools) ||
          JSON.stringify([...data.tools].sort()) !==
          JSON.stringify([...runtime.clientTools].sort())
      ) {
        close('应用工具声明不匹配')
        return
      }
      clearTimeout(timer)
      function sendToApp(message: Record<string, unknown>, timeoutMs: number) {
        if (closed) {
          return Promise.reject(SdkErrorCode.APP_CLOSED())
        }
        return new Promise<unknown>((resolve, reject) => {
          const id = createApplicationRequestId()
          const timeout = setTimeout(() => {
            pending.delete(id)
            reject(ErrorCode.INTERNAL_APPLICATION_TOOL_TIMEOUT())
          }, timeoutMs)
          pending.set(id, { resolve, reject, timer: timeout, validateTool: message.type === 'request' })
          endpoint.send({ ...message, id })
        })
      }
      const idle = () => !closed && !pending.size && !requests.busy && identity.user?.id === userId
      const client: AppConnection = {
        resources: data.resources === true
          ? {
              sleep: (sleeping) => endpoint.send({ type: 'sleep', sleeping }),
              canRelease: data.releaseWhilePristine === true
                ? async () => idle() && await sendToApp({ type: 'canRelease' }, 1000) === true && idle()
                : undefined,
            }
          : undefined,
        prepareSystemUpdate: data.prepareSystemUpdate === true ? () => sendToApp({ type: 'prepareSystemUpdate' }, 20000) : undefined,
        appNavigation: data.appNavigation === true,
        persistentNavigation: data.persistentNavigation === true,
        close: () => close(),
        cancelInteractions: () =>
          endpoint.send({
            type: 'event',
            name: 'runtime.interactions.cancelled',
            data: {},
          }),
        navigate: (params) => {
          for (const key of Object.keys(currentParams)) {
            delete currentParams[key]
          }
          Object.assign(currentParams, params)
          endpoint.send({
            type: 'event',
            name: 'runtime.navigation',
            data: params,
          })
        },
        invoke: async (name, args) => {
          await current()
          if (!runtime.clientTools.includes(name)) {
            throw ErrorCode.INTERNAL_APPLICATION_TOOL_FORBIDDEN()
          }
          return sendToApp({ type: 'request', method: name, args }, 300000)
        },
      }
      lifetime.ready(data.heartbeat === true, client.resources)
      resolveReady(client)
      return
    }
    if (typeof data.id !== 'string' || data.id.length > 80) {
      return
    }
    if (data.type === 'cancelLocalPick' || data.type === 'cancelRequest') {
      requests.cancel(data.id)
      return
    }
    if (!ready() && data.type !== 'request') {
      return
    }
    if (data.type === 'response') {
      const p = pending.get(data.id)
      if (!p) {
        return
      }
      clearTimeout(p.timer)
      pending.delete(data.id)
      try {
        if (p.validateTool) {
          await current()
        }
      } catch (e) {
        p.reject(
          e instanceof Error
            ? e
            : ErrorCode.INTERNAL_APPLICATION_AUTHORIZATION_EXPIRED(),
        )
        return
      }
      data.ok === true
        ? p.resolve(data.data)
        : p.reject(
            ErrorCode.INTERNAL_APPLICATION_EXECUTION_FAILED(
              typeof data.error === 'string'
                ? data.error.slice(0, 300)
                : '应用执行失败',
            ),
          )
      return
    }
    if (data.type !== 'request') {
      return
    }
    if (typeof data.method !== 'string') {
      return
    }
    await requests.dispatch(message as BridgeRequest)
  }
  connections.set(windowKey, {
    appId: runtime.appId,
    promise,
    get ready() {
      return ready()
    },
    close: () => close(),
  })
  const handshake = {
    type: 'tbox.connect',
    windowBar: embeddedWindow && hasWindowBar.value,
    windowActive: isApplicationActive(runtime.appId, windowKey),
    acceptBrowserSelection: true,
    nativeFilePicker: hasNativeFilePicker(),
    hostHandlesTopInset: embeddedWindow,
    layout: transport.getLayout?.(),
    requestStatusBackground: embeddedWindow && isNativeIos(),
    protocol: APP_PROTOCOL,
    sdkVersion: APP_SDK_VERSION,
    nonce,
    context: {
      appId: runtime.appId,
      releaseId: runtime.releaseId,
      generation: runtime.generation,
      subject: runtime.subject,
      params: { ...params },
    },
  }
  try {
    endpoint.start(handshake, receive, () => {
      if (!closed) {
        const error = SdkErrorCode.APP_CLOSED('应用内容进程已退出，请重新打开')
        close(error.message)
        onInvalidated?.(error, 'lost')
      }
    })
  } catch {
    close('无法建立应用连接')
  }
  return {
    promise,
    close: () => close(),
    get phase() {
      return lifetime.phase
    },
  }
}
export async function prepareApplicationForClose(windowKey: string) {
  const connection = connections.get(windowKey)
  // A window still waiting for its first interactive page has no editor to check.
  if (connection?.ready === false) {
    return
  }
  const client = await connection?.promise
  if (client?.prepareSystemUpdate && await client.prepareSystemUpdate() !== true) {
    throw ErrorCode.INTERNAL_UNSAVED_APPLICATION_CHANGES('请先保存当前应用的修改')
  }
  if (connection && connections.get(windowKey) !== connection) {
    throw SdkErrorCode.APP_RUNTIME_EXPIRED('应用已重新加载，请重新关闭窗口')
  }
}
export async function prepareApplicationsForSystemUpdate() {
  await Promise.all(Array.from(connections.values(), async ({ promise }) => {
    const client = await promise
    if (client.prepareSystemUpdate && await client.prepareSystemUpdate() !== true) {
      throw ErrorCode.INTERNAL_UNSAVED_APPLICATION_CHANGES('应用中的修改尚未保存，请返回应用处理后重试。')
    }
  }))
}
export async function invokeApplicationTool(
  value: unknown,
  open: (args: unknown) => Promise<unknown>,
) {
  if (!value || typeof value !== 'object') {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_TOOL_ARGUMENTS()
  }
  const a = value as {
    appId: string
    releaseId: string
    generation: number
    tool: string
    arguments: unknown
  }
  if (
    Object.keys(a).some(
      (k) =>
        !['appId', 'releaseId', 'generation', 'tool', 'arguments'].includes(k),
    ) ||
    typeof a.appId !== 'string' ||
    typeof a.tool !== 'string'
  ) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_TOOL_ARGUMENTS()
  }
  const runtime = await descriptor(a.appId, { online: true })
  if (
    runtime.releaseId !== a.releaseId ||
    runtime.generation !== a.generation ||
    !runtime.clientTools.includes(a.tool)
  ) {
    throw ErrorCode.INTERNAL_APPLICATION_TOOL_AUTHORIZATION_EXPIRED()
  }
  const opening = open({ appId: a.appId })
  const windowKey = navigation.application?.appId === a.appId ? navigation.windowKey ?? a.appId : a.appId
  await opening
  // Window creation can precede the SDK handshake.
  const started = Date.now()
  while (!connections.has(windowKey) && Date.now() - started < 15000) {
    await new Promise((r) => setTimeout(r, 30))
  }
  const connection = connections.get(windowKey)
  if (!connection) {
    throw ErrorCode.INTERNAL_APPLICATION_NOT_OPEN()
  }
  return (await connection.promise).invoke(a.tool, a.arguments)
}
export function closeApplicationRuntimes() {
  for (const connection of connections.values()) {
    connection.close()
  }
  connections.clear()
}
/** Trusted application adapters delegate interaction UI into their isolated application. */
export async function invokeDeclaredApplicationTool(
  appId: string,
  tool: string,
  args: unknown,
  open: (value: unknown) => Promise<unknown>,
) {
  const runtime = await descriptor(appId, { online: true })
  return invokeApplicationTool(
    {
      appId,
      releaseId: runtime.releaseId,
      generation: runtime.generation,
      tool,
      arguments: args,
    },
    open,
  )
}
export function cancelApplicationInteractions(appId: string) {
  for (const connection of connections.values()) {
    if (connection.appId === appId) {
      void connection.promise.then((client) => client.cancelInteractions()).catch(() => {})
    }
  }
}

/** Wait for the existing SDK handshake before acknowledging a native cold-start request. */
export async function waitForApplicationRuntime(appId: string, signal?: AbortSignal) {
  const windowKey = navigation.application?.appId === appId ? navigation.windowKey ?? appId : appId
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      throw SdkErrorCode.REQUEST_CANCELLED()
    }
    const connection = connections.get(windowKey)
    if (connection) {
      await connection.promise
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
  }
  throw SdkErrorCode.REQUEST_TIMEOUT('应用尚未完成初始化，打开后可继续处理快捷指令')
}
