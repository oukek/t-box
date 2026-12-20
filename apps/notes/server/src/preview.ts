import type { EntityManager } from 'typeorm'
import { NotesError } from '@t-box/notes-contracts'
import { Entry } from './entities.js'

/**
 * Run under list's installation lock. The index never loads bodies, and a
 * single-note read never returns attachment bytes or follows image URLs.
 */
export async function notePreview(db: EntityManager, subject: string, args: Record<string, unknown>, version: number) {
  if (args.preview === 'titles') {
    const page = Number(args.page ?? 0)
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) {
      throw NotesError.NOTES_INVALID()
    }
    const titles = await db.getRepository(Entry).createQueryBuilder('note').select('note.id', 'id').addSelect('note.updated', 'updated').addSelect('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.title\'))', 'title').addSelect('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.pinned\'))', 'pinned').where('note.subject = :subject', { subject }).andWhere('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.kind\')) = \'note\'').andWhere('JSON_UNQUOTE(JSON_EXTRACT(note.item, \'$.deleted\')) = \'false\'').orderBy('pinned', 'DESC').addOrderBy('note.updated', 'DESC').addOrderBy('note.id', 'ASC').offset(page * 8).limit(9).getRawMany<{ id: string, updated: string, title: string, pinned: string }>()
    return { version, titles: titles.slice(0, 8).map((row) => ({ ...row, pinned: row.pinned === 'true' })), more: titles.length > 8 }
  }
  if (args.preview !== 'read' || typeof args.id !== 'string' || !/^[\da-f-]{36}$/.test(args.id)) {
    throw NotesError.NOTES_INVALID()
  }
  const entry = await db.findOneBy(Entry, { subject, id: args.id })
  if (entry?.item.kind !== 'note' || entry.item.deleted) {
    return { note: null }
  }
  const { id, title, blocks } = entry.item
  return {
    note: {
      id,
      title,
      updated: entry.updated,
      blocks: blocks.map(({ kind, text, checked }) => ({ kind, text: kind === 'image' ? '' : text, checked })),
    },
  }
}
