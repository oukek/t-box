import type { BackendInvocation } from '@t-box/app-contracts'
import type { BoardEntry } from '@t-box/whiteboard-contracts'
import type { EntityManager } from 'typeorm'
import { createHash } from 'node:crypto'
import { fingerprint } from '@t-box/server-foundation/persistence/operations'
import {
  assetId,
  assetsOf,
  BoardError,
  boardId,
  boardText,
  cleanText,
  fields,
  validateBoard,
} from '@t-box/whiteboard-contracts'
import { In, LessThan } from 'typeorm'
import { Asset, Entry, Receipt, Snapshot } from './entities.js'

function metadata({ id, title, updated, count, pinned, deleted, revision }: BoardEntry): BoardEntry {
  return { id, title, updated, count, pinned, deleted, revision }
}

async function save(db: EntityManager, r: BackendInvocation) {
  const { subject, arguments: args } = r
  if (
    !fields(args, 'board revision label pinned deleted') ||
    !Number.isSafeInteger(args.revision) ||
    Number(args.revision) < 0 ||
    !cleanText(args.label ?? '', 60) ||
    typeof args.pinned !== 'boolean' ||
    typeof args.deleted !== 'boolean'
  ) {
    throw BoardError.BOARD_INVALID()
  }
  const board = validateBoard(args.board)
  const { id, title } = board
  const key = fingerprint(['save', r.generation, r.invocationId])
  const hash = fingerprint(args)
  const prior = await db.findOneBy(Receipt, { subject, key })
  if (prior) {
    if (prior.hash !== hash) {
      throw BoardError.BOARD_CONFLICT()
    }
    return prior.response
  }
  const old = await db.findOneBy(Entry, { subject, id })
  if ((old?.revision ?? 0) !== args.revision) {
    throw BoardError.BOARD_CONFLICT()
  }
  const assets = assetsOf(board)
  if (assets.length && (await db.countBy(Asset, { subject, hash: In(assets) })) !== assets.length) {
    throw BoardError.BOARD_INVALID('请等待原稿中的图片上传完成')
  }
  const revision = args.revision + 1
  const updated = new Date().toISOString()
  const entry = {
    id,
    title,
    revision,
    updated,
    count: board.blocks.length,
    pinned: args.pinned,
    deleted: args.deleted,
  }
  const label = typeof args.label === 'string' ? args.label.trim() : ''
  await db.insert(Snapshot, { subject, id, revision, updated, board, label })
  await db.save(Entry, { subject, ...entry, searchable: boardText(board) })
  await db.insert(Receipt, { subject, key, hash, response: { entry } })
  // Named snapshots are never expired. Retain the latest 30 ordinary saves in addition.
  if (revision > 30) {
    const [cutoff] = await db.find(Snapshot, {
      where: { subject, id, label: '' },
      select: { revision: true },
      order: { revision: 'DESC' },
      skip: 29,
      take: 1,
    })
    if (cutoff) {
      await db.delete(Snapshot, { subject, id, label: '', revision: LessThan(cutoff.revision) })
    }
  }
  return { entry }
}

async function upload(db: EntityManager, subject: string, args: unknown) {
  if (
    !fields(args, 'hash mime data') ||
    !assetId(args.hash) ||
    !['image/png', 'image/jpeg'].includes(String(args.mime)) ||
    typeof args.data !== 'string' ||
    args.data.length > 800000 ||
    !args.data
  ) {
    throw BoardError.BOARD_INVALID()
  }
  const data = Buffer.from(args.data, 'base64')
  const valid =
    args.mime === 'image/png'
      ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : data.subarray(0, 3).toString('hex') === 'ffd8ff'
  const hash = createHash('sha256').update(data).digest('hex')
  if (!valid || hash !== args.hash || data.toString('base64') !== args.data) {
    throw BoardError.BOARD_INVALID('图片内容不完整')
  }
  if (!(await db.existsBy(Asset, { subject, hash }))) {
    const usage = await db
      .createQueryBuilder(Asset, 'asset')
      .select('SUM(OCTET_LENGTH(asset.data))', 'bytes')
      .where('asset.subject=:subject', { subject })
      .getRawOne<{ bytes: string }>()
    if (Number(usage?.bytes ?? 0) + data.length > 200 * 1024 * 1024) {
      throw BoardError.BOARD_LIMIT('账号画板图片空间不足，请先导出原稿')
    }
    await db.insert(Asset, { subject, hash, mime: String(args.mime), data })
  }
  return { hash }
}

export async function library(db: EntityManager, r: BackendInvocation) {
  const { subject, arguments: args } = r
  if (r.method === 'save') {
    return save(db, r)
  }
  if (r.method === 'upload') {
    return upload(db, subject, args)
  }
  if (r.method === 'asset') {
    if (!fields(args, 'hash') || !assetId(args.hash)) {
      throw BoardError.BOARD_INVALID()
    }
    const asset = await db.findOneBy(Asset, { subject, hash: args.hash })
    if (!asset) {
      throw BoardError.BOARD_MISSING()
    }
    return { mime: asset.mime, data: asset.data.toString('base64') }
  }
  if (r.method === 'list') {
    if (
      !fields(args, 'cursor recent search') ||
      (args.cursor !== undefined && !boardId(args.cursor)) ||
      !cleanText(args.search ?? '', 100)
    ) {
      throw BoardError.BOARD_INVALID()
    }
    const query = db
      .createQueryBuilder(Entry, 'doc')
      .select([
        'doc.id',
        'doc.title',
        'doc.revision',
        'doc.updated',
        'doc.pinned',
        'doc.deleted',
        'doc.count',
      ])
      .where('doc.subject=:subject', { subject })
    if (args.search) {
      query.andWhere('LOCATE(:query,doc.searchable)>0', { query: args.search })
    }
    if (args.recent === true) {
      return {
        rows: (await query.andWhere('doc.deleted=0').orderBy('doc.updated', 'DESC').take(6).getMany()).map(
          metadata,
        ),
      }
    }
    if (args.cursor) {
      query.andWhere('doc.id>:cursor', { cursor: args.cursor })
    }
    const rows = await query.orderBy('doc.id', 'ASC').take(101).getMany()
    return { rows: rows.slice(0, 100).map(metadata), next: rows.length > 100 ? rows[99]!.id : null }
  }
  if (
    !fields(args, 'id revision') ||
    !boardId(args.id) ||
    (args.revision !== undefined && (!Number.isSafeInteger(args.revision) || Number(args.revision) < 1))
  ) {
    throw BoardError.BOARD_INVALID()
  }
  const id = args.id
  const entry = await db.findOneBy(Entry, { subject, id })
  if (!entry) {
    throw BoardError.BOARD_MISSING()
  }
  if (r.method === 'versions') {
    const where = { subject, id, ...(args.revision ? { revision: LessThan(Number(args.revision)) } : {}) }
    const rows = await db.find(Snapshot, {
      where,
      select: { revision: true, updated: true, label: true },
      order: { revision: 'DESC' },
      take: 101,
    })
    return { rows: rows.slice(0, 100), next: rows.length > 100 ? rows[99]!.revision : null }
  }
  if (r.method === 'load') {
    const revision = Number(args.revision ?? entry.revision)
    const version = await db.findOneBy(Snapshot, { subject, id, revision })
    if (!version) {
      throw BoardError.BOARD_MISSING()
    }
    return { entry: metadata(entry), revision, label: version.label, board: version.board }
  }
  throw BoardError.BOARD_INVALID()
}
