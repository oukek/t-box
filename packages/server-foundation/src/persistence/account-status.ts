import type { EntityManager } from 'typeorm'

/** Read the platform's permanent tombstones; app uninstall/temporary disable is not account closure. */
export async function deactivatedAccounts(db: EntityManager, ids: string[], appId?: string): Promise<Set<string>> {
  if (!ids.length) {
    return new Set()
  }
  // Child applications use SHA256(appId:userId); never match by nickname, phone or WeChat.
  const key = appId ? 'SHA2(CONCAT(:appId,\':\',d.user_id),256)' : 'd.user_id'
  const rows = await db.createQueryBuilder().select(key, 'id').from('account_deactivations', 'd').where(`${key} IN (:...ids)`, { ids: [...new Set(ids)], appId }).getRawMany<{ id: string }>()
  return new Set(rows.map((row) => row.id))
}

export function accountDisplayName(name: string, deactivated: boolean) {
  return deactivated ? `${name}（账号已永久停用）` : name
}
