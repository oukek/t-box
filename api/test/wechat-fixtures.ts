import type { DataSource } from 'typeorm'
import { randomBytes } from 'node:crypto'
import { In } from 'typeorm'
import { AccountPreference, CredentialAccount, LoginCredential, WechatAccountFlow } from '../src/identity/account-entities.js'
import { WechatAccountEntity, WechatFlowEntity } from '../src/identity/wechat-entities.js'
import { WechatUnionIdentity } from '../src/identity/wechat-union.js'
import { assertDisposableDatabase } from './fixtures.js'

export const fixtureAppId = () => 'wx' + randomBytes(8).toString('hex')

/** Only remove this run's credentials. The multi-account tables have no cascading deletes. */
export async function cleanupWechatLogins(source: DataSource, ...appIds: string[]) {
  assertDisposableDatabase(source.options.database)
  await source.transaction(async (db) => {
    const scope = In(appIds)
    const credentials = await db.getRepository(LoginCredential).find({
      where: { kind: 'wechat', scope },
      select: { id: true },
    })
    if (credentials.length) {
      const credentialId = In(credentials.map(({ id }) => id))
      await db.getRepository(WechatAccountFlow).delete({ credentialId })
      await db.getRepository(AccountPreference).delete({ credentialId })
      await db.getRepository(CredentialAccount).delete({ credentialId })
      await db.getRepository(LoginCredential).delete({ id: credentialId })
    }
    await db.getRepository(WechatUnionIdentity).delete({ appId: scope })
    await db.getRepository(WechatFlowEntity).delete({ appId: scope })
    await db.getRepository(WechatAccountEntity).delete({ appId: scope })
  })
}
