import type { Actor } from '@t-box/app-server-sdk'
import type { DriveItem } from '@t-box/shared'
import type { EntityManager } from 'typeorm'
import type { ResourceService } from './service.js'
import { randomUUID } from 'node:crypto'
import { ResourceEntity } from '@t-box/server-foundation/persistence/resource-entity'
import { isoTime } from '@t-box/server-foundation/time'
import { parseId } from '@t-box/server-foundation/validation'
import { In, IsNull } from 'typeorm'
import { ErrorCode } from '../error-codes.js'
import { assertAccountActive } from '../identity/deactivation-entities.js'

const libraryTable = 'resource_library'
interface LibraryRow {
  item_id: string
  folder_name: string | null
  parent_id: string | null
  favorite: number
  recent: string
  trashed: number
}
type Tree = Map<string, DriveItem>
function invalid(message = '文件或目录已变更，请刷新后重试'): never {
  throw ErrorCode.INVALID_QUERY(message)
}

// Missing metadata places existing uploads at the root without a data migration.
async function readTree(db: EntityManager, user: string) {
  const tree: Tree = new Map()
  const files = await db.getRepository(ResourceEntity).find({
    select: { id: true, name: true, mime_type: true, source: true, size: true, created_at: true },
    where: { user_id: user, deleted_at: IsNull() },
    order: { created_at: 'DESC', id: 'ASC' },
  })
  for (const { id, name, mime_type: mimeType, source, size, created_at } of files) {
    const file = { id, name, mimeType, source, size, createdAt: isoTime(created_at) }
    tree.set(id, { id, name, parent: null, favorite: false, recent: 0, trashed: false, file })
  }
  const rows = await db.createQueryBuilder()
    .select('l.item_id,l.folder_name,l.parent_id,l.favorite,l.recent,l.trashed')
    .from(libraryTable, 'l')
    .where('l.user_id=:user', { user })
    .getRawMany<LibraryRow>()
  for (const row of rows) {
    const id = row.item_id
    const file = tree.get(id)?.file
    if (row.folder_name || file) {
      tree.set(id, { id, name: row.folder_name ?? file!.name, parent: row.parent_id, favorite: !!row.favorite, recent: Number(row.recent), trashed: !!row.trashed, file })
    }
  }
  return tree
}

function destination(tree: Tree, parent: string | null, exclude?: string) {
  const seen = new Set([exclude])
  for (let id = parent; id;) {
    const folder = tree.get(id)
    if (!folder || folder.file || folder.trashed || seen.has(id)) {
      invalid('请选择有效目录，不能移入自身或子目录')
    }
    seen.add(id)
    id = folder.parent
  }
}

async function save(db: EntityManager, user: string, item: DriveItem) {
  await db.createQueryBuilder().insert().into(libraryTable).values({
    user_id: user,
    item_id: item.id,
    folder_name: item.file ? null : item.name,
    parent_id: item.parent,
    favorite: item.favorite,
    recent: item.recent,
    trashed: item.trashed,
  }).orUpdate(['folder_name', 'parent_id', 'favorite', 'recent', 'trashed']).execute()
}

async function placeUpload(db: EntityManager, user: string, id: string, parent: string) {
  destination(await readTree(db, user), parent)
  await db.createQueryBuilder()
    .insert()
    .into(libraryTable)
    .values({ user_id: user, item_id: id, parent_id: parent })
    .execute()
}

function children(tree: Tree, root: DriveItem, includeTrash = false) {
  const group = [root]
  for (const item of group) {
    if (!item.file) {
      group.push(...[...tree.values()].filter((other) => other.parent === item.id && (includeTrash || !other.trashed)))
    }
  }
  return group
}

function checkFolders(tree: Tree, count: number) {
  if ([...tree.values()].filter((item) => !item.file).length + count > 200) {
    invalid('最多创建 200 个目录，含回收站')
  }
}

function uniqueName(tree: Tree, parent: string | null, name: string, limit: number) {
  const existing = new Set([...tree.values()].filter((row) => !row.trashed && row.parent === parent).map((row) => row.name))
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot < 20 ? name.slice(dot) : ''
  const stem = Array.from(name.slice(0, name.length - extension.length))
  for (let i = 1; ; i++) {
    const suffix = (i === 1 ? '' : ' (' + i + ')') + extension
    const candidate = stem.slice(0, limit - suffix.length).join('') + suffix
    if (!existing.has(candidate)) {
      return candidate
    }
  }
}

export class FileLibrary {
  constructor(private resources: ResourceService) {}

  upload(actor: Actor, name: string, bytes: Buffer, folder?: string) {
    if (!folder) {
      return this.resources.create(actor, name, bytes)
    }
    const parent = parseId(folder)
    return this.resources.create(actor, name, bytes, 'uploaded', false, undefined, undefined, (db, id) => placeUpload(db, actor.user.id, id, parent))
  }

  list(actor: Actor) {
    return this.resources.source.transaction(async (db) => {
      await assertAccountActive(db, actor.user.id)
      return [...(await readTree(db, actor.user.id)).values()]
    })
  }

  async change(actor: Actor, value: unknown) {
    if (!value || typeof value !== 'object') {
      invalid('缺少操作参数')
    }
    const { action, id, parent, name, favorite } = value as Record<string, unknown>
    const user = actor.user.id
    const target = parent === null || parent === undefined ? null : parseId(parent)
    if (action === 'copy') {
      return this.copy(user, parseId(id), target)
    }
    const purge: string[] = []
    const result = await this.resources.source.transaction(async (db) => {
      await assertAccountActive(db, user, true)
      const tree = await readTree(db, user)
      if (action === 'mkdir') {
        destination(tree, target)
        checkFolders(tree, 1)
        if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\\/\r\n]/.test(name) || ['.', '..'].includes(name.trim())) {
          invalid('请输入有效目录名称')
        }
        if ([...tree.values()].some((item) => !item.file && !item.trashed && item.parent === target && item.name === name.trim())) {
          invalid('该目录已存在')
        }
        const folder = { id: randomUUID(), name: name.trim(), parent: target, favorite: false, recent: 0, trashed: false }
        await save(db, user, folder)
        return folder.id
      }
      const item = tree.get(parseId(id))
      if (!item || item.trashed !== (action === 'restore' || action === 'delete')) {
        invalid()
      }
      destination(tree, item.parent)
      switch (action) {
        case 'recent':
          item.recent = Date.now()
          break
        case 'favorite':
          if (typeof favorite !== 'boolean') {
            invalid()
          }
          item.favorite = favorite
          break
        case 'move':
          destination(tree, target, item.id)
          if (!item.file && item.parent !== target) {
            item.name = uniqueName(tree, target, item.name, 100)
          }
          item.parent = target
          break
        case 'trash':
          item.trashed = true
          break
        case 'restore':
          if (!item.file) {
            item.name = uniqueName(tree, item.parent, item.name, 100)
          }
          item.trashed = false
          break
        case 'delete': {
          const group = children(tree, item, true)
          const ids = group.map((row) => row.id)
          purge.push(...group.filter((row) => row.file).map((row) => row.id))
          if (purge.length) {
            await db.getRepository(ResourceEntity).update(
              { user_id: user, id: In(purge), deleted_at: IsNull() },
              { deleted_at: () => 'UTC_TIMESTAMP(3)' },
            )
          }
          await db.createQueryBuilder()
            .delete()
            .from(libraryTable)
            .where('user_id=:user AND item_id IN (:...ids)', { user, ids })
            .execute()
          return item.id
        }
        default:
          invalid('未知文件操作')
      }
      await save(db, user, item)
      return item.id
    })
    // Storage cleanup is retryable through ResourceService.purgeDeleted.
    for (const id of purge) {
      await this.resources.purge(id).catch(() => {})
    }
    return result
  }

  // Stage independent objects on their original backends without holding account locks.
  private async copy(user: string, id: string, parent: string | null) {
    const plan = async (db: EntityManager, lock: boolean) => {
      await assertAccountActive(db, user, lock)
      const tree = await readTree(db, user)
      const item = tree.get(id)
      if (!item || item.trashed) {
        invalid()
      }
      destination(tree, item.parent)
      destination(tree, parent, id)
      const group = children(tree, item)
      const files = group.flatMap((entry) => entry.file ?? [])
      checkFolders(tree, group.length - files.length)
      await this.resources.checkCapacity(db, user, files.length, files.reduce((sum, file) => sum + file.size, 0))
      return { group, copyName: uniqueName(tree, parent, '副本 ' + item.name, item.file ? 200 : 100) }
    }
    const source = this.resources.source
    const { group } = await source.transaction((db) => plan(db, false))
    const ids = new Map(group.map((entry) => [entry.id, randomUUID()]))
    const staged = new Map<string, { storage_backend: string, object_path: string }>()
    const root = ids.get(id)!
    try {
      for (const entry of group) {
        if (!entry.file) {
          continue
        }
        const row = await source.getRepository(ResourceEntity).findOne({
          select: { storage_backend: true, object_path: true },
          where: { id: entry.id, user_id: user, deleted_at: IsNull() },
        })
        if (!row) {
          invalid()
        }
        const store = this.resources.storage.get(row.storage_backend)
        const key = ids.get(entry.id)!
        const path = store.path?.(key) ?? key
        const bytes = await store.read(row.object_path || entry.id)
        if (bytes.length !== entry.file.size) {
          throw ErrorCode.RESOURCE_MISSING()
        }
        await store.write(path, bytes, { name: entry.name, mimeType: entry.file.mimeType })
        staged.set(entry.id, { storage_backend: row.storage_backend, object_path: path })
      }
      await source.transaction(async (db) => {
        const { group: current, copyName } = await plan(db, true)
        const signature = (items: DriveItem[]) => JSON.stringify(items.map((entry) => [entry.id, entry.parent, entry.name]).sort())
        if (signature(current) !== signature(group)) {
          invalid()
        }
        for (const entry of group) {
          const key = ids.get(entry.id)!
          const name = entry.id === id ? copyName : entry.name
          if (entry.file) {
            await db.getRepository(ResourceEntity).insert({ id: key, user_id: user, name, ...staged.get(entry.id)!, size: entry.file.size, source: entry.file.source, mime_type: entry.file.mimeType })
          }
          await save(db, user, { ...entry, id: key, name, parent: entry.id === id ? parent : ids.get(entry.parent!)!, recent: 0, favorite: false })
        }
      })
      return root
    } catch (error) {
      // Keep the staged objects if a connection failure leaves the commit uncertain.
      const committed = await source.createQueryBuilder()
        .from(libraryTable, 'l')
        .where('l.user_id=:user AND l.item_id=:root', { user, root })
        .getExists()
        .catch(() => true)
      if (!committed) {
        for (const file of staged.values()) {
          await this.resources.removeApplicationAsset({ path: file.object_path, storageBackend: file.storage_backend }).catch(() => {})
        }
      }
      throw error
    }
  }
}
