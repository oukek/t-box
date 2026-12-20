import type { ApplicationContext } from '@t-box/app-contracts'
import type { AppClient } from '@t-box/app-sdk'
import type { ShellPanelApi } from '@t-box/app-shell-sdk'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { createAppClient } from '@t-box/app-sdk'
import { createHostTransport } from '../app-runtime/sdkHost'

/**
 * A short-lived SDK channel, separate from every application window. Only the
 * two API calls are exposed, never the user's token, host or another app's API.
 */
export function panelApi(appId: string, expected: Pick<ApplicationContext, 'releaseId' | 'generation' | 'subject'>, signal: AbortSignal, current: () => boolean): ShellPanelApi {
  let client: AppClient | undefined
  function api() {
    if (signal.aborted || !current()) {
      throw new DOMException('面板已关闭', 'AbortError')
    }
    if (!client) {
      client = createAppClient(createHostTransport({
        appId,
        windowKey: 'panel-' + createApplicationRequestId(),
        expected,
      }))
      signal.addEventListener('abort', () => client?.dispose(), { once: true })
    }
    return client.api
  }
  return {
    async request<T>(path: string, input: Parameters<ShellPanelApi['request']>[1] = {}, options: Parameters<ShellPanelApi['request']>[2] = {}) {
      return api().request<T>(path, input, { timeoutMs: 6000, ...options, signal })
    },
    async invoke<T>(method: string, args: unknown, options: Parameters<ShellPanelApi['invoke']>[2] = {}) {
      return api().invoke<T>(method, args, { timeoutMs: 6000, ...options, signal })
    },
  }
}
