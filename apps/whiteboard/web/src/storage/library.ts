import type { AppClient, ApplicationContext } from '@t-box/app-sdk'
import type { Board, BoardEntry, BoardVersion } from '@t-box/whiteboard-contracts'
import type { Loaded, LocalEntry } from './local'
import type { Picture } from './media'
import { assetsOf, BoardError, validateBoard } from '@t-box/whiteboard-contracts'
import { shallowRef } from 'vue'
import { LocalLibrary } from './local'
import { unpackImage } from './media'

export interface Version extends BoardVersion {
  location: 'local' | 'cloud'
}
export function behind(entry: LocalEntry) {
  return entry.remote !== undefined && entry.synced < entry.revision
}
export class Library {
  readonly local: LocalLibrary
  private readonly verified = shallowRef<ApplicationContext>()
  private connecting?: Promise<boolean>
  private readonly jobs = new Map<string, Promise<LocalEntry>>()
  private readonly uploaded = new Set<string>()
  private readonly abort = new AbortController()
  constructor(
    private readonly client: AppClient,
    private readonly context: ApplicationContext,
  ) {
    this.local = new LocalLibrary(client)
    if (context.access !== 'local') {
      this.verified.value = context
    }
  }

  get cloud() {
    const current = this.verified.value
    return !!current && current.capabilities.includes('api.invoke') &&
      ['list', 'load', 'save'].every((m) => current.permissions.includes('whiteboard.' + m))
  }

  get generationAllowed() {
    const current = this.verified.value
    return this.cloud && this.context.platform !== 'ios' &&
      !!current?.permissions.includes('whiteboard.eligibility') &&
      current.permissions.includes('whiteboard.generate')
  }

  // Even a signed-in account receives a local context at launch. Upgrade only
  // after mounting. The host revalidates the exact installation on every RPC.
  async connect() {
    if (this.verified.value || this.abort.signal.aborted) {
      return this.cloud
    }
    this.connecting ??= this.verify().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private async verify() {
    const session = await this.client.auth.getSession()
    if (session.status !== 'signed_in' || session.subject !== this.context.subject) {
      return false
    }
    const online = await this.client.runtime.getContext({ online: true })
    this.abort.signal.throwIfAborted()
    if (online.access !== 'online' || online.subject !== this.context.subject ||
      online.appId !== this.context.appId || online.generation !== this.context.generation ||
      online.releaseId !== this.context.releaseId) {
      return false
    }
    this.verified.value = online
    return this.cloud
  }

  dispose() {
    this.verified.value = undefined
    this.abort.abort()
    this.uploaded.clear()
  }

  private async request<T>(method: string, args: unknown, idempotencyKey?: string) {
    this.abort.signal.throwIfAborted()
    if (!this.cloud && !(await this.connect())) {
      throw BoardError.BOARD_ACCESS('请联网并登录后打开账号库')
    }
    return this.client.api.invoke<T>(method, args, { signal: this.abort.signal, idempotencyKey })
  }

  async catalog(search = '') {
    const result: BoardEntry[] = []
    let cursor: string | undefined
    do {
      const page: { rows: BoardEntry[], next?: string } = await this.request('list', { cursor, search })
      result.push(...page.rows)
      cursor = page.next
    } while (cursor)
    return result
  }

  async images(board: Board) {
    const result: Record<string, string> = {}
    for (const hash of assetsOf(board)) {
      const local = await this.local.asset(hash)
      if (local) {
        result[hash] = local
        continue
      }
      const { mime, data } = await this.request<Picture>('asset', { hash })
      const source = 'data:' + mime + ';base64,' + data
      await this.local.addAsset(hash, source)
      result[hash] = source
    }
    return result
  }

  async versions(entry: LocalEntry) {
    const list: Version[] = entry.versions.map((v) => ({ ...v, location: 'local' }))
    if (this.cloud && entry.remote) {
      let revision: number | undefined
      const cached = new Map(entry.versions.map((v, index) => [v.remote, list[index]]))
      do {
        const page: { rows: BoardVersion[], next?: number } = await this.request('versions', {
          id: entry.id,
          revision,
        })
        for (const v of page.rows) {
          const local = cached.get(v.revision)
          if (local) {
            // Older clients cached the current document without its version
            // name. Keep the local revision for editing, and recover the label.
            local.label = v.label
          } else {
            list.push({ ...v, location: 'cloud' })
          }
        }
        revision = page.next
      } while (revision)
    }
    return list.sort((a, b) => b.updated.localeCompare(a.updated))
  }

  async version(id: string, v: Version) {
    if (v.location === 'local') {
      return this.local.read(id, v.revision)
    }
    return validateBoard((await this.request<{ board: Board }>('load', { id, revision: v.revision })).board)
  }

  async open(id: string, known?: BoardEntry): Promise<Loaded> {
    const old = await this.local.entry(id)
    if (
      old &&
      (old.remote === undefined || behind(old) || (known && known.revision <= old.remote))
    ) {
      return { entry: old, board: await this.local.read(id, old.revision) }
    }
    try {
      // A deep link can arrive before the local launch has been revalidated.
      // Join the in-flight verification so an online device sees server edits.
      if (old && !this.cloud && !await this.connect()) {
        return { entry: old, board: await this.local.read(id, old.revision), cached: true }
      }
      return await this.download(id, old?.revision ?? 0)
    } catch (error) {
      const { code, status } = error as { code?: string, status?: number }
      const unavailable = (status && status >= 500) || (code && ['NETWORK_REQUIRED', 'REQUEST_TIMEOUT', 'REQUEST_FAILED', 'SERVICE_UNAVAILABLE'].includes(code))
      if (!old || !unavailable || (status && status >= 400 && status < 500)) {
        throw error
      }
      this.abort.signal.throwIfAborted()
      return { entry: old, board: await this.local.read(id, old.revision), cached: true }
    }
  }

  async download(id: string, base: number, replaceAfterCopy = false): Promise<Loaded> {
    const { board: raw, entry, label } = await this.request<{ board: Board, entry: BoardEntry, label?: string }>('load', { id })
    const board = validateBoard(raw)
    if (board.id !== id || entry.id !== id) {
      throw BoardError.BOARD_INVALID()
    }
    const cached = await this.local.entry(id)
    if (cached && cached.remote === entry.revision && !behind(cached)) {
      return { entry: cached, board }
    }
    await this.images(board)
    this.abort.signal.throwIfAborted()
    const next = await this.local.write(board, base, { label }, entry, replaceAfterCopy)
    return { board, entry: next }
  }

  async send(id: string): Promise<LocalEntry> {
    const pending = this.jobs.get(id)
    if (pending) {
      return pending
    }
    const job = this.flush(id).finally(() => this.jobs.delete(id))
    this.jobs.set(id, job)
    return job
  }

  private async flush(id: string): Promise<LocalEntry> {
    for (;;) {
      this.abort.signal.throwIfAborted()
      const head = await this.local.change(id, (old) => {
        if (!old || !behind(old) || old.sending) {
          return
        }
        // Freeze the exact revision BEFORE issuing the request. If the response
        // is lost, even a later edit must replay this receipt first.
        // Preserve each explicitly named checkpoint even if the very first
        // upload is offline. Earlier local-only history is never included.
        const first = old.syncFrom ?? (old.remote === 0 ? old.revision : 1)
        const named = [...old.versions]
          .reverse()
          .find((v) => v.revision > old.synced && v.revision >= first && v.label)
        return { next: { ...old, sending: named?.revision ?? old.revision } }
      })
      if (!head) {
        throw BoardError.BOARD_MISSING()
      }
      if (!behind(head) || !head.sending) {
        return head
      }
      const version = head.versions.find((v) => v.revision === head.sending)
      if (!version) {
        throw BoardError.BOARD_MISSING()
      }
      const board = await this.local.read(id, version.revision)
      for (const hash of assetsOf(board)) {
        if (this.uploaded.has(hash)) {
          continue
        }
        const src = await this.local.asset(hash)
        if (!src) {
          throw BoardError.BOARD_MISSING('图片尚未存入本机')
        }
        await this.request('upload', { hash, ...unpackImage(src) }, hash)
        this.uploaded.add(hash)
      }
      const { entry } = await this.request<{ entry: BoardEntry }>(
        'save',
        {
          board,
          revision: head.remote,
          label: version.label,
          deleted: version.deleted,
          pinned: version.pinned,
        },
        version.key,
      )
      this.abort.signal.throwIfAborted()
      await this.local.change(id, (current) => {
        if (!current || current.sending !== version.revision) {
          return
        }
        const versions = current.versions.map((v) =>
          v.revision === version.revision ? { ...v, remote: entry.revision } : v,
        )
        return {
          next: {
            ...current,
            versions,
            sending: undefined,
            synced: version.revision,
            remote: entry.revision,
          },
        }
      })
    }
  }
}
