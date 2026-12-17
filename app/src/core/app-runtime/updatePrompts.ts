import type { ApplicationUpdateInfo, MarketEntry } from '@t-box/app-contracts'
import { ErrorCode } from '../../error-codes.js'

export function availableUpdate(
  entry: MarketEntry | undefined,
): ApplicationUpdateInfo | null {
  const installed = entry?.installation
  if (
    !entry ||
    !installed ||
    installed.status !== 'active' ||
    installed.operationId ||
    installed.targetReleaseId ||
    installed.releaseId === entry.release.releaseId
  ) {
    return null
  }
  return {
    appId: entry.release.appId,
    name: entry.release.manifest.name,
    installedVersion: installed.version || installed.releaseId,
    version: entry.release.manifest.version,
    releaseId: entry.release.releaseId,
    releaseNotes: entry.releaseNotes || '',
    prompt: entry.installedUpdatePrompt || { mode: 'default' },
  }
}
export interface UpdatePromptEvent {
  promptId: string
  update: ApplicationUpdateInfo | null
}
/** App-bound acknowledgement with a deadline; missing or broken custom UI falls back. */
export class UpdatePromptRegistry {
  private handlers = new Map<
    string,
    {
      owner: object
      registrationId: string
      emit(event: UpdatePromptEvent): void
    }
  >()

  private displayed = new Map<string, string>()
  private pending = new Map<
    string,
    {
      id: string
      update: ApplicationUpdateInfo
      sent: boolean
      finish(shown: boolean): void
    }
  >()

  constructor(private readonly timeoutMs = 2000) {}

  register(
    windowKey: string,
    owner: object,
    registrationId: string,
    emit: (event: UpdatePromptEvent) => void,
  ) {
    const previous = this.handlers.get(windowKey)
    if (previous && previous.owner !== owner) {
      throw ErrorCode.INTERNAL_UPDATE_PROMPT_ALREADY_HANDLED()
    }
    if (previous) {
      this.cancel(windowKey)
    }
    this.handlers.set(windowKey, { owner, registrationId, emit })
    this.deliver(windowKey)
  }

  unregister(windowKey: string, owner: object, registrationId?: string) {
    const handler = this.handlers.get(windowKey)
    if (
      handler?.owner !== owner ||
      (registrationId && registrationId !== handler.registrationId)
    ) {
      return
    }
    this.cancel(windowKey)
    this.handlers.delete(windowKey)
  }

  request(update: ApplicationUpdateInfo, windowKey = update.appId): Promise<boolean> {
    this.cancel(windowKey)
    if (update.prompt.mode !== 'custom') {
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      const id = crypto.randomUUID()
      let timer: ReturnType<typeof setTimeout>
      const finish = (shown: boolean) => {
        if (this.pending.get(windowKey)?.id !== id) {
          return
        }
        clearTimeout(timer)
        this.pending.delete(windowKey)
        // Abort a late handler so it cannot open custom UI on top of the fallback.
        if (shown) {
          this.displayed.set(windowKey, id)
        } else {
          this.emitCancelled(windowKey, id)
        }
        resolve(shown)
      }
      timer = setTimeout(finish, this.timeoutMs, false)
      this.pending.set(windowKey, { id, update, sent: false, finish })
      this.deliver(windowKey)
    })
  }

  respond(windowKey: string, owner: object, promptId: string, shown: boolean) {
    const pending = this.pending.get(windowKey)
    if (
      this.handlers.get(windowKey)?.owner !== owner ||
      pending?.id !== promptId ||
      !pending.sent
    ) {
      return false
    }
    pending.finish(shown)
    return true
  }

  cancel(windowKey: string) {
    this.pending.get(windowKey)?.finish(false)
    const displayed = this.displayed.get(windowKey)
    this.displayed.delete(windowKey)
    if (displayed) {
      this.emitCancelled(windowKey, displayed)
    }
  }

  private emitCancelled(windowKey: string, promptId: string) {
    try {
      this.handlers.get(windowKey)?.emit({ promptId, update: null })
    } catch {
      /* A broken app cannot block the host fallback. */
    }
  }

  private deliver(windowKey: string) {
    const pending = this.pending.get(windowKey)
    const handler = this.handlers.get(windowKey)
    if (!pending || !handler || pending.sent) {
      return
    }
    pending.sent = true
    try {
      handler.emit({ promptId: pending.id, update: pending.update })
    } catch {
      pending.finish(false)
    }
  }
}
export const updatePrompts = new UpdatePromptRegistry()
