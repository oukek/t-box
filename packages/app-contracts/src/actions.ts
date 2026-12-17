/** Optional application-owned entry points, independent of AI tool exposure. */
export interface ApplicationActionDefinition {
  id: string
  /** Increment when this action's parameter/result contract breaks. */
  version: number
  title: string
  description: string
  inputSchema: Record<string, object | string | number | boolean | null>
  effect: 'read' | 'write'
  background: boolean
  /** Explicit opt-in for foreground calls from other installed applications. */
  crossApplication?: boolean
}
export interface InstalledApplicationAction extends ApplicationActionDefinition {
  appId: string
  releaseId: string
  generation: number
}
export const CALL_APPLICATION_ACTIONS_PERMISSION = 'actions.call'
export interface CrossApplicationAction extends Pick<ApplicationActionDefinition, 'id' | 'title' | 'description' | 'inputSchema' | 'version' | 'effect'> {
  appId: string
  appName: string
}
export interface ApplicationActionCall {
  appId: string
  actionId: string
  version: number
  arguments: Record<string, unknown>
  /** Required for writes. Reuse only for retries of the same operation. */
  idempotencyKey?: string
}
export interface ShortcutTemplateInput {
  title: string
  actionId: string
  actionVersion: number
  arguments: Record<string, unknown>
  /** JSON pointers into existing string fields; evaluated once per shortcut run. */
  runtimeBindings?: Record<string, 'now' | 'today'>
}
