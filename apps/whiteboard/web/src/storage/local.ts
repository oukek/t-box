import type { AppClient, DatabaseDocument, DatabasePayload, DatabaseWrite } from '@t-box/app-sdk'
import type { Board, BoardEntry, BoardVersion } from '@t-box/whiteboard-contracts'
import { assetId, BoardError, boardText, validateBoard } from '@t-box/whiteboard-contracts'
import { uuid } from '../drawing/document'
import { digestImage } from './media'

type DB = Awaited<ReturnType<AppClient['database']['open']>>
export interface Revision extends BoardVersion {
  key: string
  pinned: boolean
  deleted: boolean
  remote?: number
  /** Already retained by the server. Only locally created names pin a local snapshot. */
  downloaded?: boolean
}
export interface LocalEntry extends BoardEntry {
  versions: Revision[]
  search: string
  /** Undefined for a local-only document. Zero means creation has not yet been acknowledged. */
  remote?: number
  synced: number
  /** Local revisions created before the user opted in must stay on this device. */
  syncFrom?: number
  sending?: number
}
export interface Change { pinned?: boolean, deleted?: boolean, label?: string, cloud?: boolean }
export interface Loaded {
  entry: LocalEntry
  board: Board
  cached?: boolean
}
function decode(row: DatabaseDocument) {
  return JSON.parse(row.index as string) as LocalEntry
}
const put = (index: LocalEntry): DatabaseWrite => ({
  action: 'put',
  collection: 'boards',
  document: { id: index.id, index: JSON.stringify(index) },
})
const path = (id: string, revision: number) => id + '.' + revision
function databaseRace(e: unknown) {
  return String((e as { code?: string })?.code).endsWith('DATABASE_CONFLICT')
}
function transient(e: unknown) {
  const code = (e as { code?: string })?.code
  return code === 'DATABASE_UNAVAILABLE' || code === 'REQUEST_TIMEOUT' || code === 'REQUEST_FAILED'
}

export class LocalLibrary {
  private connection?: Promise<DB>
  constructor(private readonly client: AppClient) {}

  // Share a concurrent open. A native host waking up may time out once, but
  // its rejected promise must not permanently disable the Save/Retry buttons.
  private get ready() {
    if (!this.connection) {
      const open = () => this.client.database.open('drawings')
      const first = open().catch((error) => {
        if (!transient(error)) {
          throw error
        }
        return open()
      })
      this.connection = first
      void first.catch((error) => {
        if (this.connection === first && transient(error)) {
          this.connection = undefined
        }
      })
    }
    return this.connection
  }

  async watch(onChange: () => void) {
    return (await this.ready).onChange((change) => {
      if (change.collections.includes('boards')) {
        onChange()
      }
    })
  }

  async entries() {
    const db = await this.ready
    const entries: LocalEntry[] = []
    for (let offset = 0; ; offset += 10) {
      const page = await db.collection('boards').page({ offset, limit: 10 })
      entries.push(...page.rows.map(decode))
      if (offset + 10 >= page.total) {
        break
      }
    }
    return entries
  }

  async entry(id: string) {
    const row = await (await this.ready).collection('boards').get(id)
    return row ? decode(row) : undefined
  }

  async read(id: string, revision: number) {
    const raw = await (await this.ready).payload(path(id, revision))
    if (!raw) {
      throw BoardError.BOARD_MISSING()
    }
    const board = validateBoard(JSON.parse(raw))
    if (board.id !== id) {
      throw BoardError.BOARD_INVALID()
    }
    return board
  }

  async asset(hash: string) {
    if (!assetId(hash)) {
      throw BoardError.BOARD_INVALID()
    }
    return (await this.ready).payload('image.' + hash)
  }

  async addAsset(hash: string, source: string) {
    if ((await digestImage(source)) !== hash) {
      throw BoardError.BOARD_INVALID('图片校验失败')
    }
    if (await this.asset(hash)) {
      return
    }
    await (
      await this.ready
    ).commit(
      [{ collection: 'images', action: 'put', document: { id: hash } }],
      [{ id: 'image.' + hash, data: source }],
    )
  }

  // One atomic operation per accepted edit, including pruning old unlabelled
  // snapshots. A stale editor can never overwrite a newer committed revision.
  async change(
    id: string,
    mutate: (old: LocalEntry | undefined) => { next: LocalEntry, payloads?: DatabasePayload[] } | undefined,
  ) {
    const db = await this.ready
    let unconfirmed: LocalEntry | undefined
    let retried = false
    for (let attempt = 0; attempt < 8; attempt++) {
      const read = () => db.collection('boards').page({ equals: id })
      const { rows, revision } = await read().catch((e) => {
        if (!transient(e) || retried) {
          throw e
        }
        retried = true
        return read()
      })
      const old = rows[0] ? decode(rows[0]) : undefined
      // A timed-out commit may already have succeeded. Only acknowledge our
      // exact write, never a competing edit with the same revision number.
      if (unconfirmed && old && JSON.stringify(unconfirmed) === JSON.stringify(old)) {
        return old
      }
      const update = mutate(old)
      if (!update) {
        return old
      }
      try {
        const { next, payloads } = update
        if (payloads?.length) {
          await db.commit([put(next)], payloads, revision)
        } else {
          await db.transaction([put(next)], revision)
        }
        return next
      } catch (e) {
        if (transient(e) && !retried && attempt < 7) {
          retried = true
          unconfirmed = update.next
          continue
        }
        if (!databaseRace(e) || attempt === 7) {
          throw e
        }
      }
    }
    throw BoardError.BOARD_CONFLICT()
  }

  async write(board: Board, base: number, opts: Change = {}, download?: BoardEntry, replaceAfterCopy = false): Promise<LocalEntry> {
    const { id, title } = validateBoard(board)
    const raw = JSON.stringify(board)
    const index = await this.change(id, (old) => {
      if ((old?.revision ?? 0) !== base || (download && old && !replaceAfterCopy && (old.remote === undefined || old.synced < old.revision))) {
        throw BoardError.BOARD_CONFLICT()
      }
      const revision = base + 1
      const updated = download?.updated ?? new Date().toISOString()
      const pinned = download?.pinned ?? opts.pinned ?? old?.pinned ?? false
      const deleted = download?.deleted ?? opts.deleted ?? old?.deleted ?? false
      const remote = download?.revision ?? old?.remote ?? (opts.cloud ? 0 : undefined)
      const synced = download ? revision : (old?.synced ?? 0)
      const version: Revision = {
        revision,
        updated,
        label: opts.label?.trim().slice(0, 60) ?? '',
        pinned,
        deleted,
        key: uuid(),
        remote: download?.revision,
        downloaded: !!download || undefined,
      }
      const payloads: DatabasePayload[] = [{ id: path(id, revision), data: raw }]
      const versions = [version]
      let ordinary = version.label && !version.downloaded ? 0 : 1
      for (const prev of old?.versions ?? []) {
        if ((prev.label && !prev.downloaded) || prev.revision === old?.sending || ordinary++ < 8) {
          versions.push(prev)
        } else {
          payloads.push({ id: path(id, prev.revision), data: null })
        }
      }
      const next: LocalEntry = {
        id,
        title,
        revision,
        updated,
        pinned,
        deleted,
        count: board.blocks.length,
        versions,
        remote,
        synced,
        syncFrom: download ? undefined : old?.remote === undefined && opts.cloud ? revision : old?.syncFrom,
        sending: download ? undefined : old?.sending,
        search: boardText(board).slice(0, 2000),
      }
      // Reserve index space for ordinary edits, an in-flight upload and the
      // searchable text. A full list of names must not block future autosaves.
      if (version.label && !download && (
        versions.filter((v) => v.label && !v.downloaded).length > 190 ||
        JSON.stringify(put({ ...next, search: '', title: '' })).length > 48_000
      )) {
        throw BoardError.BOARD_LIMIT('命名版本已满，请另存一张画板')
      }
      return { next, payloads }
    })
    return index!
  }
}
