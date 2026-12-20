import type {
  ApplicationBridgeEvent,
  ApplicationContext,
  ApplicationLayout,
  BridgeRequest,
  BridgeResponse,
  FilePickOptions,
  HostMethod,
} from '@t-box/app-contracts'
import type { AppClient, AppTransport, RequestOptions } from '@t-box/app-sdk'
import {
  APP_PROTOCOL,
  APP_SDK_VERSION,
  applicationPayloadLimit,
  applicationShortcut,
  createApplicationRequestId,
} from '@t-box/app-contracts'
import { AppSdkError, createAppClient, SdkErrorCode } from '@t-box/app-sdk'
import { selectBrowserFiles } from '@t-box/app-sdk/browser-picker'
import { cancelCommandFocus } from './commandFocus.js'
import { ErrorCode } from './error-codes.js'
import { observeStatusBackground } from './statusBackground.js'

export { focusCommandInput } from './commandFocus.js'

export interface WindowResources {
  /** Pause nonessential work. A sleeping window remains connected. */
  onSleepChange?: (sleeping: boolean) => void
  /** Only for windows that can be recreated from launch parameters until first interaction. */
  releaseWhilePristine?: boolean
}

export interface WebContext {
  subject: string
  appId: string
  releaseId: string
  generation: number
  params: Record<string, string>
}
/** No host token, cookies, model credentials or native plugin handle crosses this boundary. */
export function connectApplication(
  handlers: Record<string, (args: unknown) => unknown | Promise<unknown>>,
): Promise<{
  context: WebContext
  nativeFilePicker: boolean
  onShortcut: NonNullable<AppTransport['onShortcut']>
  getLayout(): ApplicationLayout | null
  call<T>(
    method: HostMethod,
    args: unknown,
    options?: RequestOptions,
  ): Promise<T>
  listen(listener: (event: ApplicationBridgeEvent) => void): () => void
  ready(options?: { resources?: WindowResources, appNavigation?: boolean, persistentNavigation?: boolean, beforeSystemUpdate?: () => Promise<boolean> | boolean }): void
  close(): void
}> {
  return new Promise((resolve, reject) => {
    const advertisedOrigin = new URLSearchParams(location.hash.slice(1)).get(
      'tbox-host',
    )
    const referrerOrigin = document.referrer
      ? new URL(document.referrer).origin
      : null
    // Self reloads (including Vite HMR) may use the app itself as referrer.
    // The handshake still verifies the actual parent window AND its advertised origin.
    const expectedOrigin =
      referrerOrigin &&
      referrerOrigin !== 'null' &&
      referrerOrigin !== location.origin
        ? referrerOrigin
        : advertisedOrigin
    if (
      !expectedOrigin ||
      (advertisedOrigin && advertisedOrigin !== expectedOrigin)
    ) {
      reject(ErrorCode.INTERNAL_INVALID_HOST_ORIGIN())
      return
    }
    const timer = setTimeout(() => {
      // eslint-disable-next-line ts/no-use-before-define -- The timeout runs after accept is initialized and registered.
      window.removeEventListener('message', accept)
      reject(ErrorCode.INTERNAL_HOST_CONNECTION_TIMEOUT())
    }, 15000)
    const accept = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        event.origin !== expectedOrigin ||
        event.data?.type !== 'tbox.connect' ||
        event.data.protocol !== APP_PROTOCOL ||
        typeof event.data.nonce !== 'string' ||
        event.ports.length !== 1
      ) {
        return
      }
      window.removeEventListener('message', accept)
      clearTimeout(timer)
      function setWindowBar(visible: unknown) {
        if (typeof visible === 'boolean' && document.documentElement) {
          document.documentElement.dataset.windowBar = visible ? 'shown' : 'hidden'
        }
      }
      let layout: ApplicationLayout | null = null
      function setLayout(next?: ApplicationLayout) {
        const edges = ['top', 'right', 'bottom', 'left'] as const
        if (!next || !edges.every((edge) => [next.safeArea?.[edge], next.contentSafeArea?.[edge]].every((n) => Number.isFinite(n) && n >= 0))) {
          return
        }
        layout = Object.freeze({ safeArea: Object.freeze({ ...next.safeArea }), contentSafeArea: Object.freeze({ ...next.contentSafeArea }) })
        for (const edge of edges) {
          document.documentElement.style.setProperty('--tbox-safe-' + edge, layout.safeArea[edge] + 'px')
          document.documentElement.style.setProperty('--tbox-content-safe-' + edge, layout.contentSafeArea[edge] + 'px')
        }
      }
      setLayout(event.data.layout)
      setWindowBar(event.data.windowBar)
      // WebKit exposes the device inset even inside an already inset iframe.
      if (event.data.hostHandlesTopInset === true) {
        document.documentElement.style.setProperty('--tbox-content-safe-top', '0px')
      }
      const port = event.ports[0]!
      let stopBackground: (() => void) | undefined
      let resources: WindowResources | undefined
      let sleeping = false
      let touched = false
      const touch = () => {
        touched = true
      }
      const interactions = ['input', 'change', 'compositionstart', 'keydown', 'pointerdown', 'click', 'drop', 'paste']
      function observeBackground() {
        if (event.data.requestStatusBackground === true && !stopBackground) {
          stopBackground = observeStatusBackground((color) => port.postMessage({ type: 'statusBackground', color }))
        }
      }
      let beforeSystemUpdate: (() => Promise<boolean> | boolean) | undefined
      const pending = new Map<
        string,
        {
          resolve(v: unknown): void
          reject(e: Error): void
          timer: ReturnType<typeof setTimeout>
          cleanup(): void
        }
      >()
      let closed = false
      let windowActive = event.data.windowActive !== false
      let localSelection: AbortController | undefined
      async function selectInWindow(options: FilePickOptions, signal?: AbortSignal) {
        if (!windowActive) {
          throw SdkErrorCode.NAVIGATION_DENIED('请先切回发起请求的应用')
        }
        if (localSelection) {
          throw SdkErrorCode.FILE_PICKER_BUSY()
        }
        const controller = new AbortController()
        localSelection = controller
        try {
          return await selectBrowserFiles(options, signal ? AbortSignal.any([controller.signal, signal]) : controller.signal)
        } finally {
          localSelection = undefined
        }
      }
      const listeners = new Set<(event: ApplicationBridgeEvent) => void>()
      port.onmessage = async ({
        data,
      }: MessageEvent<
        BridgeRequest | { type: 'probe', id: string } | { type: 'sleep', sleeping: boolean } | { type: 'canRelease', id: string } | BridgeResponse | ApplicationBridgeEvent | { type: 'windowBar', visible: boolean } | { type: 'windowActive', active: boolean } | { type: 'prepareSystemUpdate', id: string }
      >) => {
        if (!data || closed) {
          return
        }
        if (data.type === 'probe') {
          port.postMessage({ type: 'alive', id: data.id })
          return
        }
        if (data.type === 'windowBar') {
          setWindowBar(data.visible)
          return
        }
        if (data.type === 'sleep') {
          if (sleeping !== data.sleeping) {
            sleeping = data.sleeping
            if (sleeping) {
              stopBackground?.()
              stopBackground = undefined
            } else {
              observeBackground()
            }
            resources?.onSleepChange?.(sleeping)
          }
          return
        }
        if (data.type === 'canRelease') {
          // Never invoke a save/confirm dialog in a hidden window.
          const safe = sleeping && resources?.releaseWhilePristine === true && !touched &&
            !beforeSystemUpdate && !localSelection && !pending.size &&
            !document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]')
          port.postMessage({ type: 'response', id: data.id, ok: true, data: safe })
          return
        }
        if (data.type === 'windowActive') {
          windowActive = data.active
          if (!windowActive) {
            cancelCommandFocus()
            localSelection?.abort(SdkErrorCode.REQUEST_CANCELLED())
          }
          return
        }
        if (data.type === 'event') {
          if (['settings.open', 'commands.run', 'runtime.navigation'].includes(data.name)) {
            touch()
          }
          if (data.name === 'settings.open' && !windowActive) {
            return
          }
          if (data.name === 'commands.run' && (!windowActive || document.querySelector('dialog[open]'))) {
            return
          }
          if (data.name === 'runtime.layout') {
            setLayout(data.data as ApplicationLayout)
          }
          for (const listener of listeners) {
            listener(data)
          }
          return
        }
        if (typeof data.id !== 'string') {
          return
        }
        if (data.type === 'response') {
          const wait = pending.get(data.id)
          if (!wait) {
            return
          }
          clearTimeout(wait.timer)
          wait.cleanup()
          pending.delete(data.id)
          if (data.ok) {
            wait.resolve(data.data)
          } else {
            wait.reject(
              AppSdkError.from(
                data.failure ??
                ErrorCode.INTERNAL_HOST_REQUEST_FAILED(
                  data.error || '请求失败',
                ),
              ),
            )
          }
        } else if (data.type === 'prepareSystemUpdate') {
          let saved = false
          try {
            saved = (!beforeSystemUpdate || await beforeSystemUpdate()) && window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
          } catch {
            saved = false
          }
          port.postMessage({ type: 'response', id: data.id, ok: true, data: saved })
        } else if (data.type === 'request') {
          touch()
          const handler = Object.hasOwn(handlers, data.method)
            ? handlers[data.method]
            : undefined
          try {
            if (!handler) {
              throw ErrorCode.INTERNAL_TOOL_NOT_IMPLEMENTED()
            }
            port.postMessage({
              type: 'response',
              id: data.id,
              ok: true,
              data: await handler(data.args),
            })
          } catch (e) {
            port.postMessage({
              type: 'response',
              id: data.id,
              ok: false,
              error: e instanceof Error ? e.message : '执行失败',
            })
          }
        }
      }
      resolve({
        context: Object.freeze(event.data.context),
        nativeFilePicker: !!event.data.nativeFilePicker,
        getLayout: () => layout,
        onShortcut(handle) {
          function keydown(event: KeyboardEvent) {
            if (closed || !windowActive) {
              return
            }
            const shortcut = applicationShortcut(event)
            if (shortcut && !document.querySelector('dialog[open]') && handle(shortcut)) {
              event.preventDefault()
            }
          }
          window.addEventListener('keydown', keydown)
          return () => window.removeEventListener('keydown', keydown)
        },
        listen(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        ready(options = {}) {
          beforeSystemUpdate = options.beforeSystemUpdate
          if (!closed) {
            resources = options.resources
            if (resources?.releaseWhilePristine) {
              for (const name of interactions) {
                window.addEventListener(name, touch, true)
              }
            }
            port.postMessage({
              type: 'ready',
              resources: true,
              heartbeat: true,
              releaseWhilePristine: resources?.releaseWhilePristine === true,
              prepareSystemUpdate: true,
              ...(options.appNavigation === undefined
                ? {}
                : { appNavigation: options.appNavigation }),
              ...(options.persistentNavigation ? { persistentNavigation: true } : {}),
              nonce: event.data.nonce,
              tools: Object.keys(handlers),
            })
            observeBackground()
          }
        },
        async call<T>(
          method: HostMethod,
          args: unknown,
          options: RequestOptions = {},
        ): Promise<T> {
          if (closed) {
            return Promise.reject(SdkErrorCode.APP_CLOSED())
          }
          if (options.signal?.aborted) {
            return Promise.reject(SdkErrorCode.REQUEST_CANCELLED())
          }
          // Keep the browser's transient user activation inside the clicking frame.
          if (method === 'files.selectLocal' && !event.data.nativeFilePicker) {
            return selectInWindow(args as FilePickOptions, options.signal) as Promise<T>
          }
          // WKWebView and browsers require the chooser to open in the original
          // user gesture. The host still authorizes and performs the upload.
          let browserSelection: File[] | undefined
          if (event.data.acceptBrowserSelection && !event.data.nativeFilePicker && (method === 'files.pick' || method === 'files.private.pick')) {
            const pick = method === 'files.pick' ? args : (args as { options?: FilePickOptions }).options
            browserSelection = await selectInWindow((pick || {}) as FilePickOptions, options.signal)
            options.signal?.throwIfAborted()
            if (closed) {
              throw SdkErrorCode.APP_CLOSED()
            }
          }
          return new Promise<T>((resolveCall, rejectCall) => {
            const serialized = JSON.stringify(args)
            if (
              !serialized ||
              serialized.length > applicationPayloadLimit(method, args)
            ) {
              throw ErrorCode.INTERNAL_INVALID_APPLICATION_REQUEST()
            }
            const payload = method === 'cooperation.openWith' || method === 'tasks.upload' || method === 'tasks.submitOnce' || method === 'files.present' || method === 'clipboard.access' ? args : JSON.parse(serialized)
            if (browserSelection) {
              const pick = method === 'files.pick' ? payload : (payload.options ??= {})
              pick.browserSelection = browserSelection
            }
            const id = createApplicationRequestId()
            const timer = setTimeout(() => {
              pending.get(id)?.cleanup()
              pending.delete(id)
              if (method === 'cooperation.openWith' || method === 'links.openWith') {
                port.postMessage({ type: 'cancelRequest', id })
              }
              rejectCall(SdkErrorCode.REQUEST_TIMEOUT('请求超时'))
            }, options.timeoutMs ?? 15000)
            const abort = () => {
              if (['files.present', 'clipboard.access', 'files.selectLocal', 'files.pick', 'files.private.pick'].includes(method)) {
                port.postMessage({ type: 'cancelLocalPick', id })
              } else if (['api.request', 'api.invoke', 'device.access', 'device.permissions.request', 'device.invoke', 'links.openWith', 'cooperation.openWith', 'actions.call'].includes(method)) {
                port.postMessage({ type: 'cancelRequest', id })
              }
              clearTimeout(timer)
              pending.get(id)?.cleanup()
              pending.delete(id)
              rejectCall(SdkErrorCode.REQUEST_CANCELLED())
            }
            options.signal?.addEventListener('abort', abort, { once: true })
            pending.set(id, {
              resolve: resolveCall as (v: unknown) => void,
              reject: rejectCall,
              timer,
              cleanup: () =>
                options.signal?.removeEventListener('abort', abort),
            })
            try {
              port.postMessage({
                type: 'request',
                id,
                method,
                args: payload,
                options: {
                  idempotencyKey: options.idempotencyKey,
                  timeoutMs: options.timeoutMs,
                },
              })
            } catch (error) {
              clearTimeout(timer)
              pending.get(id)?.cleanup()
              pending.delete(id)
              rejectCall(AppSdkError.from(error))
            }
          })
        },
        close() {
          cancelCommandFocus()
          stopBackground?.()
          for (const name of interactions) {
            window.removeEventListener(name, touch, true)
          }
          closed = true
          localSelection?.abort(SdkErrorCode.APP_CLOSED())
          listeners.clear()
          port.close()
          for (const p of pending.values()) {
            clearTimeout(p.timer)
            p.cleanup()
            p.reject(ErrorCode.INTERNAL_APPLICATION_CLOSED())
          }
          pending.clear()
        },
      })
    }
    window.addEventListener('message', accept)
  })
}

/** Recommended app entry point. The public client is identical to the embedded adapter. */
export async function connectAppClient(
  handlers: Record<string, (args: unknown) => unknown | Promise<unknown>> = {},
): Promise<{ client: AppClient, context: ApplicationContext, ready: Awaited<ReturnType<typeof connectApplication>>['ready'] }> {
  const connection = await connectApplication(handlers)
  const client: AppClient = createAppClient(connection satisfies AppTransport)
  try {
    const context = await client.runtime.getContext()
    if (context.sdkVersion !== APP_SDK_VERSION) {
      throw SdkErrorCode.PROTOCOL_MISMATCH()
    }
    return {
      client,
      context: context as ApplicationContext,
      ready: connection.ready,
    }
  } catch (error) {
    client.dispose()
    throw error
  }
}
