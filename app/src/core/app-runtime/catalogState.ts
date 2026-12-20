import type { ApplicationMarketSettings, MarketEntry } from '@t-box/app-contracts'
import { reactive } from 'vue'

// Boot-time observers can read this state without loading the catalog, shell registry and SDK host again.
export const policyKey = 'tbox.host.market-policy.v1'
function cachedPolicy(): Partial<ApplicationMarketSettings> {
  try {
    return JSON.parse(localStorage.getItem(policyKey) || '{}') ?? {}
  } catch {
    return {}
  }
}
const cached = cachedPolicy()
export const appCatalog = reactive({
  assistantPolicyReady: typeof cached.assistantHiddenIos === 'boolean' && typeof cached.assistantHiddenWeb === 'boolean',
  marketHidden: cached.hidden === true,
  assistantHiddenIos: cached.assistantHiddenIos === true,
  assistantHiddenWeb: cached.assistantHiddenWeb === true,
  entries: [] as MarketEntry[],
  loading: false,
  error: '',
  revision: 0,
  verifiedAccount: undefined as string | undefined,
  stale: false,
})
