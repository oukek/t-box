import type { Item } from '@t-box/moments-contracts'
import { EntitySchema } from 'typeorm'

export const Owner = new EntitySchema<{
  subject: string
  generation: number
  active: boolean
  releaseId: string
  version: number
}>({
  name: 'MomentsOwner',
  tableName: 'moments_owners',
  columns: {
    subject: { type: 'char', length: 64, primary: true },
    generation: { type: 'int' },
    active: { type: 'boolean' },
    releaseId: { type: 'varchar', length: 80 },
    version: { type: 'int', default: 0 },
  },
})
export const Entry = new EntitySchema<{
  subject: string
  id: string
  revision: number
  created: string
  item: Item
}>({
  name: 'MomentsEntry',
  tableName: 'moments_entries',
  columns: {
    subject: { type: 'char', length: 64, primary: true },
    id: { type: 'varchar', length: 48, primary: true },
    revision: { type: 'int' },
    created: { type: 'varchar', length: 24 },
    item: { type: 'json' },
  },
})
export const Receipt = new EntitySchema<{
  subject: string
  key: string
  hash: string
  response: Record<string, unknown>
}>({
  name: 'MomentsReceipt',
  tableName: 'moments_receipts',
  columns: {
    subject: { type: 'char', length: 64, primary: true },
    key: { type: 'char', length: 64, primary: true },
    hash: { type: 'char', length: 64 },
    response: { type: 'json' },
  },
})
export interface Reference {
  id: string
  revision: number
}
export const Share = new EntitySchema<{
  digest: string
  subject: string
  target: string
  revision: number
  expires: string
  entries: Reference[]
}>({
  name: 'MomentsShare',
  tableName: 'moments_shares',
  columns: {
    digest: { type: 'char', length: 64, primary: true },
    subject: { type: 'char', length: 64 },
    target: { type: 'varchar', length: 48 },
    revision: { type: 'int' },
    expires: { type: 'varchar', length: 24 },
    entries: { type: 'json' },
  },
  indices: [{ columns: ['subject', 'target'], unique: true }],
})
export const momentsEntities = [Owner, Entry, Receipt, Share]
