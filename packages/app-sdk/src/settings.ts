import type { AppTransport } from './index.js'
import { createApplicationRequestId } from '@t-box/app-contracts'
import { SdkErrorCode } from './error-codes.js'

export interface SettingEntry {
  id: string
  title: string
  open(): void | Promise<void>
}

export function createSettings(call: AppTransport['call']) {
  const groups = new Map<string, Map<string, SettingEntry['open']>>()
  return {
    async register(entries: readonly SettingEntry[]) {
      if (!Array.isArray(entries) || !entries.length || entries.some((entry) => typeof entry?.open !== 'function')) {
        throw SdkErrorCode.INVALID_ARGUMENTS()
      }
      const registrationId = createApplicationRequestId()
      groups.set(registrationId, new Map(entries.map(({ id, open }) => [id, open])))
      try {
        await call('settings.register', { registrationId, entries: entries.map(({ id, title }) => ({ id, title })) })
      } catch (error) {
        groups.delete(registrationId)
        throw error
      }
      return {
        async dispose() {
          if (groups.delete(registrationId)) {
            await call('settings.unregister', { registrationId })
          }
        },
      }
    },
    open(data: unknown) {
      const { registrationId, id } = data as { registrationId: string, id: string }
      const open = groups.get(registrationId)?.get(id)
      if (open) {
        void Promise.resolve(open()).catch((error) => console.error('Application setting failed', error))
      }
    },
    clear: () => groups.clear(),
  }
}
