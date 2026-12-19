import { receiversGranted, validReceivers } from './cooperation.js'
import { ErrorCode } from './error-codes.js'
import { validFileReceiverTypes } from './file-receivers.js'
import { validApplicationIcon } from './icons.js'

export * from './actions.js'
export * from './backend.js'
export * from './brand.js'
export * from './capabilities.js'

/** Cold-start UI entry. Free text is opt-in via the separate quickInput declaration. */
export interface QuickAction {
  id: string
  title: string
  requiresLogin?: boolean
  requiredGrants?: readonly string[]
}
export function validQuickActions(value: unknown): value is QuickAction[] {
  return Array.isArray(value) && value.length <= 12 && value.every((row) =>
    row && validId(row.id) && typeof row.title === 'string' && row.title.trim() &&
    row.title.length <= 32 && !/[\r\n]/.test(row.title) &&
    (row.requiresLogin === undefined || typeof row.requiresLogin === 'boolean') &&
    (row.requiredGrants === undefined || (Array.isArray(row.requiredGrants) && row.requiredGrants.length <= 12 &&
      row.requiredGrants.every((grant: unknown) => typeof grant === 'string' && /^[a-z][\w.-]{0,99}$/i.test(grant)))) &&
      Object.keys(row).every((key) => ['id', 'title', 'requiresLogin', 'requiredGrants'].includes(key))) &&
      new Set(value.map((row) => row.id)).size === value.length
}
export interface QuickInput {
  action: string
  search?: boolean
}
export function validQuickInput(value: unknown, actions: unknown): value is QuickInput {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !validQuickActions(actions)) {
    return false
  }
  const input = value as QuickInput
  return Object.keys(input).every((key) => key === 'action' || key === 'search') &&
    (input.search === undefined || typeof input.search === 'boolean') && actions.some((action) => action.id === input.action)
}
export interface ApplicationManifest {
  quickInput?: QuickInput
  quickActions?: readonly QuickAction[]
  id: string
  name: string
  description: string
  icon: string
  /** Embedded PNG, JPEG, WebP, GIF or static SVG, at most 128 KiB. */
  iconAsset?: string
  /** Declarative live presentation; image uploads always use the image variant. */
  iconVariant?: 'image' | 'calendar' | 'clock'
  color: string
  version: string
  skillIds: readonly string[]
}
export const APP_PROTOCOL = 1 as const
export type AppPlatform = 'web' | 'android' | 'ios'
export type InstallationStatus = 'installing' | 'active' | 'revoked' | 'failed'
export type LifecycleAction = 'install' | 'update' | 'uninstall'
/** Declarative presentation only. Custom UI is registered through the app SDK. */
export interface ApplicationUpdatePrompt {
  mode: 'default' | 'custom'
  title?: string
  description?: string
  confirmText?: string
  deferText?: string
}
export interface ApplicationUpdateInfo {
  appId: string
  name: string
  installedVersion: string
  version: string
  releaseId: string
  releaseNotes: string
  prompt: ApplicationUpdatePrompt
}
export function validateUpdatePrompt(
  value: unknown,
): asserts value is ApplicationUpdatePrompt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ErrorCode.INTERNAL_INVALID_UPDATE_PROMPT()
  }
  const config = value as Record<string, unknown>
  const limits: Record<string, number> = {
    title: 60,
    description: 400,
    confirmText: 24,
    deferText: 24,
  }
  if (
    !['default', 'custom'].includes(String(config.mode)) ||
    Object.keys(config).some(
      (key) => key !== 'mode' && !Object.hasOwn(limits, key),
    )
  ) {
    throw ErrorCode.INTERNAL_INVALID_UPDATE_PROMPT()
  }
  for (const [key, limit] of Object.entries(limits)) {
    if (
      config[key] !== undefined &&
      (typeof config[key] !== 'string' ||
        (config[key] as string).length > limit)
    ) {
      throw ErrorCode.INTERNAL_INVALID_UPDATE_PROMPT_TEXT()
    }
  }
}
export interface AppRelease {
  appId: string
  releaseId: string
  manifest: ApplicationManifest
  protocol: typeof APP_PROTOCOL
  kind: 'system' | 'user'
  platforms: AppPlatform[]
  runtime:
    { type: 'shell' } | { type: 'web', entryUrl: string, integrity: string }
  backend: { type: 'none' | 'local' | 'remote', binding: string }
  permissions: string[]
  clientTools: string[]
  updatePrompt?: ApplicationUpdatePrompt
  /** App-owned system entry points. Remote apps may publish these with a new immutable release. */
  actions?: import('./actions.js').ApplicationActionDefinition[]
  /** Narrows the file types accepted under the existing incoming share grants. */
  receiveFileTypes?: string[]
  /** Static receivers support cold launches. Runtime-only apps require a live SDK registration. */
  receivers?: import('./cooperation.js').ApplicationReceivers | 'runtime'
  defaultInstalled: boolean
  /** App-owned opt-in: guests may run local features, never backend methods or grants. */
  guestAccess?: 'local'
}
// Removing cloud grants also removes the declarations whose validation requires them.
export function publicLocalRelease(release: AppRelease): AppRelease {
  const result: AppRelease = {
    ...release,
    backend: { type: 'none', binding: '' },
    permissions: release.permissions.includes('storage') ? ['storage'] : [],
    manifest: { ...release.manifest, skillIds: [] },
  }
  delete result.actions
  delete result.receiveFileTypes
  delete result.receivers
  return result
}

export interface AppInstallation {
  appId: string
  releaseId: string
  version?: string
  targetReleaseId: string | null
  generation: number
  status: InstallationStatus
  operationId: string | null
  grants: string[]
  error?: string | null
}
export interface MarketEntry {
  /** Trusted local baseline, available without an account. Never a server installation/grant. */
  localOnly?: boolean
  release: AppRelease
  /** Installed metadata may differ from the currently published update. */
  installedRelease?: AppRelease
  /** Device-local bootstrap only. This never authorizes backend requests or grants. */
  localBinding?: { subject: string, storage: boolean, sync?: boolean }
  installation: AppInstallation | null
  issue?: string | null
  releaseNotes?: string
  /** The running version owns presentation, not the newly published version. */
  installedUpdatePrompt?: ApplicationUpdatePrompt
}
export interface DeviceResourceState {
  status: 'preparing' | 'ready' | 'failed' | 'unsupported'
  completed?: number
  total?: number
}
export interface LifecycleRequest {
  operationId: string
  appId: string
  releaseId: string
  subject: string
  generation: number
  action: LifecycleAction
}
export type LifecycleReceipt =
  | { status: 'completed', receipt: Record<string, unknown> } |
  { status: 'pending' } |
  { status: 'rejected', message: string }
export interface BackendInvocation {
  invocationId: string
  appId: string
  releaseId: string
  subject: string
  generation: number
  method: string
  arguments: unknown
  /** Opaque preparation capability. Never expose it to the model or public catalog. */
  preparationTicket?: string
}
export interface RuntimeDescriptor {
  /** Local baseline can use local SDK capabilities only. */
  localOnly?: boolean
  protocol: typeof APP_PROTOCOL
  appId: string
  releaseId: string
  generation: number
  entryUrl: string
  origin: string
  permissions: string[]
  subject: string
  clientTools: string[]
  /** Content addressed public package; never contains credentials or business data. */
  integrity?: string
}
export interface BridgeRequest {
  type: 'request'
  id: string
  method: string
  args: unknown
  options?: { idempotencyKey?: string, timeoutMs?: number }
}
export interface BridgeResponse {
  type: 'response'
  id: string
  ok: boolean
  data?: unknown
  error?: string
  failure?: import('./sdk.js').ApplicationBridgeError
}
export function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value)
}
export function validateRelease(release: AppRelease): void {
  if (release.receivers !== undefined && release.receivers !== 'runtime' &&
    (!validReceivers(release.receivers) || !receiversGranted(release.receivers, release.permissions))) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RELEASE('应用接收能力声明无效')
  }
  if (release.receiveFileTypes !== undefined && (!validFileReceiverTypes(release.receiveFileTypes) || !release.permissions.some((permission) => permission === 'shares.receive.files' || permission === 'shares.receive.images'))) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RELEASE('接收文件类型声明无效')
  }
  if (release.guestAccess !== undefined && (release.guestAccess !== 'local' || release.kind !== 'system' || !release.defaultInstalled || release.runtime.type !== 'web')) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RELEASE()
  }
  if (release.actions !== undefined && (!Array.isArray(release.actions) || release.actions.length > 64 || new Set(release.actions.map((action) => action.id)).size !== release.actions.length || release.actions.some((action) => !validId(action.id) || !Number.isSafeInteger(action.version) || action.version < 1 || typeof action.title !== 'string' || !action.title || action.title.length > 100 || typeof action.description !== 'string' || action.description.length > 1000 || typeof action.background !== 'boolean' || (action.crossApplication !== undefined && typeof action.crossApplication !== 'boolean') || !['read', 'write'].includes(action.effect) || !action.inputSchema || typeof action.inputSchema !== 'object' || Array.isArray(action.inputSchema) || !release.permissions.includes(`${release.appId}.${action.id}`)))) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RELEASE()
  }
  if (release.updatePrompt !== undefined) {
    validateUpdatePrompt(release.updatePrompt)
  }
  if (
    release.manifest.iconVariant !== undefined &&
    !['image', 'calendar', 'clock'].includes(release.manifest.iconVariant)
  ) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_ICON_PRESENTATION()
  }
  if (
    (release.manifest.quickActions !== undefined && !validQuickActions(release.manifest.quickActions)) ||
    (release.manifest.quickInput !== undefined && !validQuickInput(release.manifest.quickInput, release.manifest.quickActions)) ||
    !validId(release.appId) ||
    release.manifest.id !== release.appId ||
    !/^[\w.-]{1,80}$/.test(release.releaseId) ||
    release.protocol !== APP_PROTOCOL ||
    !release.platforms.length ||
    release.platforms.some((p) => !['web', 'android', 'ios'].includes(p)) ||
    new Set(release.permissions).size !== release.permissions.length ||
      new Set(release.clientTools).size !== release.clientTools.length
  ) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_RELEASE()
  }
  if (
    release.manifest.iconAsset !== undefined &&
    !validApplicationIcon(release.manifest.iconAsset)
  ) {
    throw ErrorCode.INTERNAL_INVALID_APPLICATION_ICON_IMAGE()
  }
  if (release.runtime.type === 'web') {
    const url = new URL(release.runtime.entryUrl)
    if (
      url.username ||
      url.password ||
      url.hash ||
      !['https:', 'http:'].includes(url.protocol) ||
      (url.protocol !== 'https:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
        !/^sha256-[a-f0-9]{64}$/.test(release.runtime.integrity)
    ) {
      throw ErrorCode.INTERNAL_UNTRUSTED_APPLICATION_ORIGIN()
    }
  }
}

export type PublicationStatus = 'draft' | 'submitted' | 'published' | 'retired'
export interface ManagedRelease {
  release: AppRelease
  status: PublicationStatus
  revision: number
  releaseNotes: string
  createdAt: string
  submittedAt: string | null
  publishedAt: string | null
  readiness: { ready: boolean, reason: string, development?: boolean, pendingVerification?: boolean }
}
export interface ManagedApplication {
  appId: string
  kind: AppRelease['kind']
  currentReleaseId: string | null
  releases: ManagedRelease[]
}
export interface ApplicationPublicationEvent {
  id: string
  appId: string
  releaseId: string
  action: string
  administratorId: string
  createdAt: string
}

export * from './commands.js'
export * from './cooperation.js'
export * from './desktop-appearance.js'
export * from './device.js'
export * from './file-receivers.js'
export * from './files.js'
export * from './host-downloads.js'
export * from './icons.js'
export * from './identifiers.js'
export * from './market-settings.js'
export * from './notifications.js'

export { default as publicationColors } from './publication-colors.json' with { type: 'json' }
export * from './resources.js'
export * from './sdk.js'
export * from './search-panel.js'
export * from './search.js'

export * from './system-version.js'
export * from './tasks.js'
export * from './wallpapers.js'
