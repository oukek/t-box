import type { DeviceCapability, PanelMenu, SearchPanel, SearchPanelRequest } from '@t-box/app-contracts'
import type { AppClient } from '@t-box/app-sdk'
import type {
  ApplicationClientInteraction,
  ApplicationContractVersion,
  ApplicationManifest,
  ResourceRef,
} from '@t-box/shared'
import type { Component } from 'vue'

/** Pure, local, build-time trusted adapters. Never loaded from a published manifest. */
export interface QuickPreview {
  appId: string
  prefix?: string
  render(input: string): { detail?: string, copy?: string }
}

export type ShellPanelApi = Pick<AppClient['api'], 'request' | 'invoke'>

/** Optional activity owned by a compiled provider. All times are device epoch milliseconds. */
export interface ShellPanelActivity {
  id: string
  title: string
  detail: string
  startsAt?: number
  endsAt: number
  remindAt?: number
  action?: string
  remainingMs?: number
}

/** A bundled provider may run before its window opens. Remote manifests cannot appoint providers. */
export interface ShellSearchPanel {
  /** Explicit opt-in. This also exposes the panel before a window opens. */
  menu?: PanelMenu
  /** Only a built-in provider may participate in a default stack or passive refresh. */
  islandRole?: 'schedule' | 'tasks' | 'notes' | 'focus'
  /** Show a local empty-query panel on selection, before the app has a window. */
  previewOnSelect?: boolean
  /** Leave keyword + arguments to the existing quick action / content search. */
  selectionOnly?: boolean
  /** Request a scoped API channel only for verified, authorized online installations. */
  usesApi?: boolean
  prefix?: string
  /** A bounded expression pattern from trusted, compiled code only. */
  pattern?: string
  render(request: SearchPanelRequest & {
    signal: AbortSignal
    api?: ShellPanelApi
    memory: Map<string, string>
    /**
     * Weak key for retrying an unacknowledged write after reopening the same detail
     * panel. It is discarded on revocation, provider replacement and account change.
     */
    retryScope?: object
    storage?: {
      get(key: string): Promise<unknown>
      set(key: string, value: unknown): Promise<void>
      prepend(key: string, value: unknown, limit: number): Promise<unknown[]>
    }
  }): Promise<{
    panel: SearchPanel
    activity?: ShellPanelActivity
    /** Only released after a matching user-initiated close action on this ticket. */
    externalLinks?: Record<string, string>
    /** A local first frame may be followed by a single refresh of this still-current session. */
    refresh?: Promise<void>
    accepted?(action: string): Promise<void>
  }>
}

export interface ClientApplicationModule {
  /** Trusted independent document surface. Native key and size hints cannot be supplied by a catalog release. */
  quickDocument?: { action: string, defaultKey?: string, width: number, height: number }
  searchPanel?: ShellSearchPanel
  quickPreview?: QuickPreview
  quickArtwork?(date: Date, variant: ApplicationManifest['iconVariant']): string | undefined
  /** Build-time trusted declarations, never supplied by model output or a remote manifest. */
  sdk?: {
    restPrefixes?: readonly string[]
    /** Display and navigation only. Execution is registered by the server module. */
    backgroundTasks?: Readonly<Record<string, {
      title: string
      method: string
      resultParams(taskId: string): Record<string, string>
    }>>
    methodCapabilities?: Readonly<Record<string, 'ai'>>
    loginIntent?(params: Readonly<Record<string, unknown>>): boolean
    storage?: boolean
    deviceCapabilities?: readonly DeviceCapability[]
    /** One-way migration from app-owned legacy host keys into app-scoped SDK storage. */
    legacyStorageKeys?: Readonly<Record<string, (userId: string) => string>>
    /** Trusted native adapter; the Web app receives only a status snapshot. */
    reminders?(action: unknown): Promise<unknown>
    events?: Record<
      string,
      {
        path: string
        /** Application owns its wire payload; host owns authentication and reconnection. */
        subscribe(args: unknown): unknown
      }
    >
  }
  contractVersion: ApplicationContractVersion
  manifest: ApplicationManifest
  /** This bundled module can serve installed shell versions from minimumVersion through its own version. */
  shellCompatibility?: { minimumVersion: string }
  /** Application-owned system presentation can evolve without rewriting an immutable published release. */
  presentation?: Pick<ApplicationManifest, 'name' | 'description' | 'icon'>
  component: Component
  prepare?(): Promise<void>
  navigation: 'shell' | 'feature'
  host?: Component
  parseParams(value: unknown): Record<string, string>
  /** App-owned public links; the host only validates and routes the returned parameters. */
  resolveLink?(path: string, query: URLSearchParams): Record<string, string> | null
  props(
    params: Readonly<Record<string, string>>,
    context: Readonly<{ openRevision: number }>,
  ): Record<string, unknown>
  installation: { kind: 'system' | 'user' }
  /** Optional AI adapter. A desktop-only application does not need tools or resource hooks. */
  ai?: ClientApplicationAIAdapter
}
export interface ClientApplicationAIAdapter {
  clientTools: Record<string, (args: unknown) => Promise<unknown>>
  interactions: readonly ApplicationClientInteraction[]
  bindings(): ResourceRef[]
  authorize(resource: ResourceRef, purpose: string): Promise<boolean>
  cancelInteractions(): void
}
