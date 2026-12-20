import type { ClientApplicationModule, QuickPreview } from '@t-box/app-shell-sdk'
import { evaluateExpression, formatNumber, historyKey } from '@t-box/calculator-contracts'
import {
  APPLICATION_CONTRACT_VERSION,
  calculatorManifest,
  parseCalculatorParams,
} from '@t-box/shared'
import { defineAsyncComponent } from 'vue'
import { calculatorPanel } from './searchPanel'

export function createCalculatorShellModule(
  loadRuntime: () => Promise<{ default: import('vue').Component }>,
): ClientApplicationModule {
  const ready = loadRuntime
  return {
    contractVersion: APPLICATION_CONTRACT_VERSION,
    manifest: calculatorManifest,
    searchPanel: calculatorPanel,
    quickPreview: calculatorQuickPreview(),
    sdk: { legacyStorageKeys: { [historyKey]: (userId) => `tbox.calculator.history.v1:${userId}` } },
    component: defineAsyncComponent(ready),
    prepare: async () => {
      await ready()
    },
    navigation: 'shell',
    parseParams: parseCalculatorParams,
    props: (params, context) => ({
      nativeWindow: true,
      appId: 'calculator',
      params,
      openRevision: context.openRevision,
    }),
    installation: { kind: 'system' },
    ai: {
      clientTools: {},
      interactions: [],
      bindings: () => [],
      authorize: async () => false,
      cancelInteractions() {},
    },
  }
}

export function calculatorQuickPreview(): QuickPreview {
  return {
    appId: calculatorManifest.id,
    prefix: '=',
    render(input) {
      try {
        return { copy: formatNumber(evaluateExpression(input)) }
      } catch {
        return { detail: '检查公式或打开计算器编辑' }
      }
    },
  }
}
