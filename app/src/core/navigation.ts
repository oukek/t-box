import type { OpenAppArguments } from '@t-box/shared'
import { SdkErrorCode } from '@t-box/app-sdk'
import { nextTick, reactive, readonly, ref } from 'vue'
import { applicationModules, desktopRegistration } from '../applications/registry'
import { ErrorCode } from '../error-codes.js'
import { canFloatAssistant } from '../features/assistant/geometry'
import { clearCheckoutTicket } from '../features/billing/checkoutLink'
import { showDefaultLogin } from '../features/identity/loginEntry'
import { canOpenMarket } from './app-runtime/entryPoints'
import { parseOpenAppArguments } from './applications'
import { bridge, quickPanels } from './desktop/quick/panel'
import { hasDevicePermissionCenter, isNativeIos } from './platform'
import { identity } from './session'

export const primaryTabs = [
  { id: 'home', label: 'AI', icon: 'sparkle', hash: '#/ai' },
  { id: 'applications', label: '桌面', icon: 'apps', hash: '#/' },
] as const
type Tab = (typeof primaryTabs)[number]['id']
type Screen =
  | Exclude<Tab, 'home'> |
  'application' |
  'capabilities' |
  'resources' |
  'account' |
  'wallet' |
  'recharge' |
  'pricing' | 'memory' | 'devicePermissions' | 'shortcuts' | 'paymentHandoff'
type BackTarget = Tab | 'profile' | 'wallet'
export const tabLabel = (target: BackTarget) =>
  target === 'home' && isNativeIos()
    ? '桌面'
    : target === 'profile'
      ? '设置'
      : target === 'wallet'
        ? '余额'
        : primaryTabs.find((tab) => tab.id === target)!.label
const state = reactive<{
  screen: Screen
  application: OpenAppArguments | null
  windowKey?: string
  capabilityAppId: string | null
  revision: number
  backTo: BackTarget
  assistantOpen: boolean
}>({
  screen: 'applications',
  application: null,
  capabilityAppId: null,
  revision: 0,
  backTo: 'applications',
  assistantOpen: false,
})
export const applicationSettingsOpen = ref(false)
export const permissionsDialog = reactive({ open: false })
export const navigation = readonly(state)
let started = false
let workspaceHash = ''
let assistantWorkspaceHash = '#/'
const additionalWindows = new Map<string, { appId: string, title: string }>()

export function restoreAdditionalWindow(key: string, appId: string, title: string) {
  if (additionalWindows.size >= 30 || additionalWindows.has(key)) {
    return false
  }
  additionalWindows.set(key, { appId, title })
  return true
}
export function applicationWindowTitle(key: string) {
  return additionalWindows.get(key)?.title
}
export function forgetApplicationWindow(key: string) {
  additionalWindows.delete(key)
}
export function resetApplicationWindows() {
  additionalWindows.clear()
}

function selectWindow(appId: string, key?: unknown) {
  state.windowKey = typeof key === 'string' && additionalWindows.get(key)?.appId === appId ? key : appId
}
function clearApplicationRoute() {
  state.application = null
  state.windowKey = undefined
}

function assistantHash(hash: string, open: boolean) {
  const [path, query] = (hash || '#/').split('?')
  const params = new URLSearchParams(query)
  params.delete('__assistant')
  if (open) {
    params.set('__assistant', '1')
  }
  return `${path}${params.size ? `?${params}` : ''}`
}
function pushWorkspace(hash: string, assistant = false, replace = false) {
  workspaceHash = assistantHash(hash, false)
  state.assistantOpen = assistant
  const nextHash = assistantHash(hash, assistant)
  const key = state.screen === 'application' ? state.windowKey : undefined
  if (location.hash !== nextHash || history.state?.tboxWindow !== key) {
    const entry = key ? { tboxWindow: key } : null
    if (replace) {
      history.replaceState(entry, '', nextHash)
    } else {
      history.pushState(entry, '', nextHash)
    }
  }
  if (assistant) {
    assistantWorkspaceHash = workspaceHash
  }
}
export function openAssistant() {
  if (isNativeIos() || state.assistantOpen) {
    return
  }
  assistantWorkspaceHash = assistantHash(location.hash || '#/', false)
  state.assistantOpen = true
  history.pushState({ tboxAssistantEntry: true, tboxWindow: history.state?.tboxWindow }, '', assistantHash(assistantWorkspaceHash, true))
}
export function closeAssistant() {
  if (!state.assistantOpen) {
    return
  }
  state.assistantOpen = false
  if (history.state?.tboxAssistantEntry) {
    history.back()
  } else {
    history.replaceState(history.state, '', assistantHash(location.hash.split('?')[0] === '#/ai' ? '#/' : location.hash, false))
  }
}

function readHash() {
  const [path, rawQuery] = window.location.hash.replace(/^#/, '').split('?')
  const params = new URLSearchParams(rawQuery)
  if (isNativeIos() && (path === '/ai' || path === '/pay/wechat' || /^\/(?:ai|profile)\/(?:wallet|recharge|pricing|memory)$/.test(path || '') || /^\/applications\/[^/]+\/capabilities$/.test(path || ''))) {
    history.replaceState(null, '', '#/')
    readHash()
    return
  }
  state.assistantOpen = !isNativeIos() && (params.get('__assistant') === '1' || path === '/ai')
  params.delete('__assistant')
  const query = params.toString()
  const background = path === '/ai' || path === '/applications' || !path ? '#/' : `#${path}${query ? `?${query}` : ''}`
  if (state.assistantOpen) {
    assistantWorkspaceHash = background
  }
  // Opening/closing the assistant must not remount the application underneath.
  const key = history.state?.tboxWindow
  if (background === workspaceHash && (!state.application || (key || state.application.appId) === state.windowKey)) {
    return
  }
  workspaceHash = background
  applicationSettingsOpen.value = false
  permissionsDialog.open = false
  if (path !== '/pay/wechat') {
    clearCheckoutTicket()
  }
  const tab = primaryTabs.find((tab) => tab.hash === `#${path || '/'}`)
  for (const module of applicationModules) {
    const params = module.resolveLink?.(path || '', new URLSearchParams(query))
    if (params) {
      state.application = {
        appId: module.manifest.id,
        params: module.parseParams(params),
      }
      selectWindow(state.application.appId, key)
      state.screen = 'application'
      state.backTo = 'applications'
      state.revision++
      return
    }
  }
  if (tab || path === '/applications') {
    clearApplicationRoute()
    state.screen = 'applications'
    state.backTo = 'applications'
    return
  }
  if (path === '/profile' || path === '/profile/settings' || path === '/profile/device-permissions') {
    permissionsDialog.open = path.endsWith('device-permissions') && hasDevicePermissionCenter()
    state.application = { appId: desktopRegistration.settings, params: path.endsWith('/settings') ? { page: 'account' } : {} }
    selectWindow(desktopRegistration.settings, key)
    state.screen = 'application'
    state.backTo = 'applications'
    state.revision++
    return
  }
  // Legacy account URLs (including payment callbacks) remain valid after moving AI pages.
  const detail = /^\/(?:ai|profile)\/(wallet|recharge|pricing|resources|memory)$/.exec(
    path || '',
  )
  if (detail) {
    clearApplicationRoute()
    const params = new URLSearchParams(query)
    state.screen =
      detail[1] === 'wallet' && params.has('paymentOrder')
        ? 'recharge'
        : (detail[1] as 'wallet' | 'recharge' | 'pricing' | 'resources' | 'memory')
    state.backTo =
      state.screen === 'recharge' ||
      (state.screen === 'pricing' && params.get('from') === 'wallet')
        ? 'wallet'
        : 'home'
    return
  }
  if (path === '/profile/shortcuts') {
    if (!isNativeIos()) {
      state.application = { appId: desktopRegistration.settings, params: {} }
      selectWindow(desktopRegistration.settings)
      state.screen = 'application'
      state.backTo = 'applications'
      state.revision++
      history.replaceState(null, '', `#/applications/${desktopRegistration.settings}`)
      return
    }
    clearApplicationRoute()
    state.screen = 'shortcuts'
    state.backTo = 'profile'
    return
  }
  if (path === '/pay/wechat') {
    clearApplicationRoute()
    state.screen = 'paymentHandoff'
    state.revision++
    state.backTo = 'home'
    return
  }
  if (path?.startsWith('/applications/')) {
    const match = /^\/applications\/([^/]+)\/capabilities$/.exec(path)
    if (
      match &&
      applicationModules.some(
        (module) => module.manifest.id === match[1] && module.ai,
      )
    ) {
      clearApplicationRoute()
      state.capabilityAppId = match[1]!
      state.screen = 'capabilities'
      state.backTo = 'applications'
      return
    }
    try {
      const params = new URLSearchParams(query)
      const args = parseOpenAppArguments({
        appId: path.slice('/applications/'.length),
        params: Object.fromEntries(params),
      })
      state.application = args
      selectWindow(args.appId, key)
      state.screen = 'application'
      state.backTo = 'applications'
      state.revision++
      return
    } catch {
      /* Invalid application hashes fall back to the home screen. */
    }
  }
  clearApplicationRoute()
  state.screen = 'applications'
}

export function startNavigation() {
  if (started) {
    return
  }
  started = true
  // Reloading an owned route must validate its saved window before replaying it.
  // An external deep link has no matching marker and always takes precedence.
  if (history.state?.tboxRestoreHash === location.hash && history.state?.tboxWindow) {
    navigateTab('applications', true)
  } else {
    readHash()
  }
  window.addEventListener('hashchange', readHash)
  window.addEventListener('popstate', readHash)
}

export function navigateTab(screen: Tab, replace = false) {
  if (screen === 'home' && !isNativeIos()) {
    if (!['applications', 'application'].includes(state.screen)) {
      history.pushState(null, '', assistantHash(assistantWorkspaceHash, true))
      readHash()
    } else {
      openAssistant()
    }
    return
  }
  state.screen = 'applications'
  clearApplicationRoute()
  state.backTo = 'applications'
  pushWorkspace('#/', false, replace)
  window.scrollTo({ top: 0 })
}

function writeApplicationRoute(args: OpenAppArguments, keepAssistant: boolean, replace = false) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(args.params || {})) {
    params.set(key, value)
  }
  const query = params.size ? `?${params}` : ''
  pushWorkspace(`#/applications/${args.appId}${query}`, keepAssistant, replace)
}

export function focusApplication(destination: OpenAppArguments, replace = false, key = destination.appId) {
  state.application = destination
  state.screen = 'application'
  selectWindow(destination.appId, key)
  state.backTo = 'applications'
  writeApplicationRoute(destination, state.assistantOpen, replace)
}

export async function openApplication(value: unknown, options: { windowKey?: string, newWindowTitle?: string } = {}) {
  const args = parseOpenAppArguments(value)
  // Local tools use the profile entry to request a cloud account; keep their place underneath.
  if (args.appId === desktopRegistration.settings && !identity.user) {
    await showDefaultLogin()
    return args
  }
  const keepAssistant = state.assistantOpen && canFloatAssistant({ width: window.innerWidth, height: window.innerHeight })
  let key = options.windowKey ?? (state.screen === 'application' && state.application?.appId === args.appId ? state.windowKey : undefined)
  if (options.newWindowTitle !== undefined) {
    if (additionalWindows.size >= 30) {
      throw SdkErrorCode.DEVICE_BUSY('已打开过多窗口，请先关闭不用的窗口')
    }
    key = crypto.randomUUID()
    additionalWindows.set(key, { appId: args.appId, title: options.newWindowTitle })
  }
  state.backTo = 'applications'
  state.application = args
  state.screen = 'application'
  selectWindow(args.appId, key)
  state.revision++
  writeApplicationRoute(args, keepAssistant)
  window.scrollTo({ top: 0 })
  // Enter the launch view before a cold module download, while callers still await preparation.
  await applicationModules
    .find((module) => module.manifest.id === args.appId)
    ?.prepare?.()
  await nextTick()
  // The root has rendered the registered feature before reporting tool success.
  await nextTick()
  return args
}

export function openApplicationCapabilities(appId: string) {
  if (isNativeIos()) {
    return
  }
  if (
    !applicationModules.some(
      (module) => module.manifest.id === appId && module.ai,
    )
  ) {
    throw ErrorCode.INTERNAL_AI()
  }
  state.capabilityAppId = appId
  state.screen = 'capabilities'
  state.backTo = 'applications'
  pushWorkspace(`#/applications/${appId}/capabilities`)
  window.scrollTo({ top: 0 })
}

export function backFromApplication() {
  if (state.backTo === 'profile') {
    void openProfile()
  } else if (state.backTo === 'wallet') {
    openWallet()
  } else {
    navigateTab(state.backTo)
  }
}
const applicationInteractionsBlocked = ref(false)
export function setApplicationInteractionsBlocked(blocked: boolean) {
  applicationInteractionsBlocked.value = blocked
}
export function isApplicationActive(appId: string, key = appId) {
  const active = quickPanels.value.find((item) => item.focused && !item.closing)
  if (active) {
    return active.key === key && active.appId === appId
  }
  return !applicationInteractionsBlocked.value && state.windowKey === key && state.application?.appId === appId && state.screen === 'application'
}
export async function openMarket(targetId?: string) {
  if (!canOpenMarket(targetId)) {
    throw SdkErrorCode.CAPABILITY_UNAVAILABLE('应用市场当前不可用')
  }
  return openApplication({ appId: desktopRegistration.market, params: targetId ? { appId: targetId } : {} })
}
export function openProfile() {
  return openApplication({ appId: desktopRegistration.settings })
}
export function openResources() {
  state.screen = 'resources'
  state.backTo = 'home'
  pushWorkspace('#/ai/resources')
  window.scrollTo({ top: 0 })
}

export function openMemory() {
  if (isNativeIos()) {
    return
  }
  state.screen = 'memory'
  state.backTo = 'home'
  pushWorkspace('#/ai/memory')
  window.scrollTo({ top: 0 })
}

export function openAccountSettings() {
  return openApplication({ appId: desktopRegistration.settings, params: { page: 'account' } })
}

export function openWallet() {
  if (isNativeIos()) {
    return
  }
  state.screen = 'wallet'
  state.backTo = 'home'
  pushWorkspace('#/ai/wallet')
  window.scrollTo({ top: 0 })
}

export function openRecharge(orderId?: string) {
  if (isNativeIos()) {
    return
  }
  state.screen = 'recharge'
  state.backTo = 'wallet'
  pushWorkspace(`#/ai/recharge${orderId ? `?paymentOrder=${encodeURIComponent(orderId)}` : ''}`)
  window.scrollTo({ top: 0 })
}
export function openPricing() {
  if (isNativeIos()) {
    return
  }
  const fromWallet = state.screen === 'wallet'
  state.screen = 'pricing'
  state.backTo = fromWallet ? 'wallet' : 'home'
  pushWorkspace(`#/ai/pricing${fromWallet ? '?from=wallet' : ''}`)
  window.scrollTo({ top: 0 })
}

export function openApplicationSettings() {
  applicationSettingsOpen.value = true
}
export function openDevicePermissions() {
  permissionsDialog.open = hasDevicePermissionCenter()
}
export function openShortcuts() {
  if (bridge) {
    window.dispatchEvent(new Event('ark:quick-settings'))
    return
  }
  if (!isNativeIos()) {
    return
  }
  state.screen = 'shortcuts'
  state.backTo = 'profile'
  pushWorkspace('#/profile/shortcuts')
}
