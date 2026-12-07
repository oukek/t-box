import type { ClientApplicationModule } from '@t-box/app-shell-sdk'
import { APPLICATION_CONTRACT_VERSION } from '@t-box/app-contracts'
import { profileManifest } from '@t-box/settings-contracts'
import { defineAsyncComponent } from 'vue'
import { ErrorCode } from './error-codes.js'
import './pages/profile.css'

const ready = () => import('./pages/SettingsPage.vue')
/** The settings app keeps its historical installation ID; it has no AI adapter. */
export const profileModule: ClientApplicationModule = {
  contractVersion: APPLICATION_CONTRACT_VERSION,
  manifest: profileManifest,
  shellCompatibility: { minimumVersion: '1.0.0' },
  presentation: {
    name: '设置',
    description: '账号、安全与使用偏好',
    icon: 'settings',
  },
  sdk: { restPrefixes: [], storage: true },
  installation: { kind: 'system' },
  navigation: 'feature',
  component: defineAsyncComponent(ready),
  prepare: async () => {
    await ready()
  },
  parseParams(value): Record<string, string> {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => key !== 'page') ||
      ('page' in value && value.page !== 'account')
    ) {
      throw ErrorCode.INTERNAL_INVALID_SETTINGS_NAVIGATION()
    }
    return 'page' in value ? { page: 'account' } : {}
  },
  props: (params) => ({ page: params.page }),
}
