import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { LedgerCategoryIconEntity } from './persistence/categories-entities.js'

interface Storage {
  read(path: string): Promise<Buffer>
  remove(path: string): Promise<void>
}
interface Destination extends Storage {
  path(id: string): string
  write(path: string, bytes: Buffer, file: { name: string, mimeType: string }): Promise<void>
}
export async function migrateLedgerIcons(source: DataSource, local: Storage, remote: Destination, backend: string, verificationFailure: () => Error) {
  let migrated = 0
  const icons = await source
    .createQueryBuilder()
    .select('id,content,object_path AS path,storage_backend')
    .from('ledger_category_icons', 'ledger_category_icons')
    .where('storage_backend=\'local\' OR object_path IS NULL')
    .getRawMany()
  for (const row of icons) {
    const bytes = row.path
      ? await local.read(row.path)
      : Buffer.from(row.content)
    const path = remote.path(randomUUID())
    await remote.write(path, bytes, {
      name: '分类图标.png',
      mimeType: 'image/png',
    })
    let committed = false
    try {
      if (!(await remote.read(path)).equals(bytes)) {
        throw verificationFailure()
      }
      const result = await source
        .createQueryBuilder()
        .update('ledger_category_icons')
        .set({ storage_backend: backend, object_path: path, content: null })
        .updateEntity(false)
        .where('id=:p2 AND (storage_backend=\'local\' OR object_path IS NULL)')
        .setParameters({ p2: row.id })
        .execute()
      committed = result.affected === 1
    } catch (error) {
      const current = await source
        .getRepository(LedgerCategoryIconEntity)
        .findOne({
          select: { id: true, object_path: true },
          where: { id: row.id },
        })
      if (current?.object_path !== path) {
        await remote.remove(path)
      }
      throw error
    }
    if (committed) {
      if (row.path) {
        await local.remove(row.path)
      }
      migrated++
    } else {
      await remote.remove(path)
    }
  }
  return migrated
}
export async function ledgerStorageLocations(source: DataSource, backend: string): Promise<{ id: string, path: string }[]> {
  return source.getRepository(LedgerCategoryIconEntity).find({ select: { id: true, object_path: true }, where: { storage_backend: backend } }).then((rows) => rows.map((row) => ({ id: row.id, path: row.object_path! })))
}
