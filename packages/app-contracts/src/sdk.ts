import type { ApplicationUpdatePrompt, AppPlatform } from './index.js'

/** Additive SDK protocol; executable release protocol remains unchanged. */
export const APP_SDK_VERSION = 1 as const
export interface ApplicationContext {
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
export interface ApplicationSession {
  status: 'restoring' | 'signed_in' | 'signed_out'
  /** App-scoped identity. Never the host account ID or bearer token. */
  subject: string | null
  profile?: { nickname: string }
}
export type HostMethod =
  | 'automation.actions' | 'automation.saveShortcut' | 'device.capabilities' | 'device.permissions.request' | 'device.permissions.revoke' | 'device.invoke' |
  'updates.getAvailable' |
  'updates.openMarket' |
  'updates.presentation' |
  'updates.respond' |
  'workspace.state' | 'workspace.check' | 'drafts.list' | 'drafts.save' | 'drafts.remove' | 'files.present' | 'clipboard.access' | 'shares.take' | 'shares.ack' | 'files.selectLocal' |
  'files.pick' |
  'files.upload' |
  'files.read' |
  'files.private.pick' |
  'files.private.upload' |
  'files.private.read' |
  'device.reminders' |
  'runtime.context' |
  'auth.session' |
  'api.invoke' |
  'api.request' |
  'resources.bindings' |
  'storage.get' |
  'storage.set' |
  'storage.remove' |
  'navigation.back' |
  'navigation.open' |
  'events.subscribe' |
  'events.unsubscribe'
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
export interface ApplicationBridgeEvent {
  type: 'event'
  name:
    | 'auth.changed' |
    'runtime.closed' |
    'runtime.layout' | 'runtime.state' |
    'runtime.navigation' |
    'runtime.interactions.cancelled' |
    'app.event' |
    'app.event.error' |
    'runtime.update'
  data: unknown
}
/** JSON attachments have a separate bounded transport budget; ordinary calls remain small. */
export const APP_HTTP_MAX_BYTES = 15 * 1024 * 1024
export const APP_INVOKE_MAX_BYTES = 1024 * 1024
export const applicationPayloadLimit = (method: string) =>
  method === 'drafts.save'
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
