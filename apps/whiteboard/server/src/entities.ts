import type { Board, BoardEntry, BoardVersion } from '@t-box/whiteboard-contracts'
import { EntitySchema } from 'typeorm'

const subject = { type: 'char', length: 64, primary: true } as const
const id = { type: 'char', length: 36, primary: true } as const
const updated = { type: 'varchar', length: 24 } as const
export const Owner = new EntitySchema<{
  subject: string
  generation: number
  active: boolean
  releaseId: string
}>({
  name: 'WhiteboardOwner',
  tableName: 'whiteboard_owners',
  columns: {
    subject,
    generation: { type: 'int' },
    active: { type: 'boolean' },
    releaseId: { type: 'varchar', length: 80 },
  },
})
export const Entry = new EntitySchema<BoardEntry & { subject: string, searchable: string }>({
  name: 'WhiteboardEntry',
  tableName: 'whiteboard_documents',
  columns: {
    subject,
    id,
    updated,
    revision: { type: 'int' },
    title: { type: 'varchar', length: 80 },
    count: { type: 'int' },
    pinned: { type: 'boolean' },
    deleted: { type: 'boolean' },
    searchable: { type: 'text' },
  },
})
export const Snapshot = new EntitySchema<BoardVersion & { subject: string, id: string, board: Board }>({
  name: 'WhiteboardSnapshot',
  tableName: 'whiteboard_versions',
  columns: {
    subject,
    id,
    updated,
    revision: { type: 'int', primary: true },
    label: { type: 'varchar', length: 60 },
    board: { type: 'json' },
  },
})
export const Asset = new EntitySchema<{ subject: string, hash: string, mime: string, data: Buffer }>({
  name: 'WhiteboardAsset',
  tableName: 'whiteboard_assets',
  columns: {
    subject,
    hash: { type: 'char', length: 64, primary: true },
    mime: { type: 'varchar', length: 16 },
    data: { type: 'mediumblob' },
  },
})
export const Receipt = new EntitySchema<{
  subject: string
  key: string
  hash: string
  response: Record<string, unknown>
}>({
  name: 'WhiteboardReceipt',
  tableName: 'whiteboard_receipts',
  columns: {
    subject,
    key: { type: 'char', length: 64, primary: true },
    hash: { type: 'char', length: 64 },
    response: { type: 'json' },
  },
})
export const whiteboardEntities = [Owner, Entry, Snapshot, Asset, Receipt]
