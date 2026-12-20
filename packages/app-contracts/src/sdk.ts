import type { ApplicationUpdatePrompt, AppPlatform } from './index.js'

/** Additive SDK protocol; executable release protocol remains unchanged. */
export const APP_SDK_VERSION = 1 as const
export interface ApplicationContext {
  /** Application-owned, device-local UI state from the restored window. */
  windowState?: Readonly<Record<string, string>>
  sdkVersion: typeof APP_SDK_VERSION
  appId: string
  releaseId: string
  /** Installed release metadata for UI feature compatibility; never an authorization grant. */
  applicationVersion?: string
  generation: number
  subject: string
  platform: AppPlatform
  runtime: 'shell' | 'web'
  params: Readonly<Record<string, string>>
  /** Host can hide its legacy header after the app claims navigation at ready(). */
  supportsAppNavigation?: boolean
  hostUrl?: string
  updatePrompt?: ApplicationUpdatePrompt
  permissions: readonly string[]
  capabilities: readonly HostMethod[]
  /** A local context identifies a cached installation, not a verified account or backend grant. */
  access?: 'local' | 'online'
}
/** Complete snapshot for one live window. Progress is an integer percentage. */
export interface ApplicationDockStatus {
  unread?: number
  progress?: number
  state?: 'busy' | 'paused' | 'error'
}
export interface ApplicationSession {
  status: 'restoring' | 'signed_in' | 'signed_out'
  /** App-scoped identity. Never the host account ID or bearer token. */
  subject: string | null
  profile?: { nickname: string }
}
export const hostMethods = Object.freeze([
  'search.registerPanel',
  'search.unregisterPanel',
  'search.respond',
  'settings.register',
  'settings.unregister',
  'dock.set',
  'commands.register',
  'commands.unregister',
  'commands.shortcut',
  'tasks.submitOnce',
  'tasks.upload',
  'tasks.download',
  'tasks.start',
  'tasks.get',
  'tasks.list',
  'tasks.cancel',
  'tasks.retry',
  'automation.actions',
  'automation.saveShortcut',
  'actions.list',
  'actions.call',
  'device.access',
  'device.capabilities',
  'device.permissions.request',
  'device.permissions.revoke',
  'device.invoke',
  'updates.getAvailable',
  'updates.openMarket',
  'updates.presentation',
  'updates.respond',
  'workspace.state',
  'workspace.check',
  'drafts.list',
  'drafts.save',
  'drafts.remove',
  'files.present',
  'clipboard.access',
  'cooperation.register',
  'cooperation.unregister',
  'cooperation.openWith',
  'links.openWith',
  'shares.take',
  'shares.ack',
  'files.selectLocal',
  'files.localSources',
  'files.pick',
  'files.upload',
  'files.read',
  'files.private.pick',
  'files.private.upload',
  'files.private.read',
  'device.reminders',
  'runtime.context',
  'auth.session',
  'api.invoke',
  'api.request',
  'resources.bindings',
  'database.request',
  'database.sync',
  'storage.get',
  'storage.set',
  'storage.prepend',
  'storage.remove',
  'navigation.back',
  'navigation.open',
  'navigation.setRestorePoint',
  'navigation.openWindow',
  'system.observe',
  'events.subscribe',
  'events.unsubscribe',
] as const)
export type HostMethod = typeof hostMethods[number]
export interface ApplicationBridgeError {
  code: string
  message: string
  status?: number
}
export type SafeAreaInsets = Readonly<Record<'top' | 'right' | 'bottom' | 'left', number>>
export interface ApplicationLayout {
  readonly safeArea: SafeAreaInsets
  readonly contentSafeArea: SafeAreaInsets
}
export interface ApplicationSystemState {
  lifecycle: 'active' | 'inactive' | 'background'
  network: 'offline' | 'unknown' | 'reachable' | 'unreachable'
  theme: 'light' | 'dark'
  language: string
}

export interface ApplicationBridgeEvent {
  type: 'event'
  name:
    | 'auth.changed' |
    'search.request' | 'search.cancel' | 'search.cleared' | 'storage.changed' |
    'database.changed' | 'runtime.closed' |
    'runtime.layout' | 'runtime.state' | 'runtime.system' |
    'device.permissions.changed' | 'runtime.navigation' | 'commands.run' | 'settings.open' | 'settings.cleared' | 'tasks.changed' |
    'runtime.interactions.cancelled' |
    'app.event' |
    'app.event.error' |
    'runtime.update'
  data: unknown
}
/** JSON attachments have a separate bounded transport budget; ordinary calls remain small. */
export const APP_HTTP_MAX_BYTES = 15 * 1024 * 1024
export const APP_INVOKE_MAX_BYTES = 1024 * 1024
export const applicationPayloadLimit = (method: string, args?: unknown) =>
  method === 'database.request' && (args as { op?: string } | null)?.op === 'commit'
    ? 2200000 // payloads are strings, which can double in size when JSON escaped
    : method === 'drafts.save'
      ? 2000000
      : method === 'api.invoke'
        ? APP_INVOKE_MAX_BYTES
        : [
            'api.request',
            'files.upload',
            'files.read',
            'files.private.upload',
            'files.private.read',
          ].includes(method)
            ? APP_HTTP_MAX_BYTES
            : 64000
