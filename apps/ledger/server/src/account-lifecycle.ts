import type { ApplicationAccountLifecycle } from '@t-box/server-foundation/account-lifecycle'

import { createLedgerRows } from './ledgers/create.js'

export const accountLifecycle: ApplicationAccountLifecycle = {
  appId: 'ledger',
  async registered({ db, userId }) {
    if (await db.createQueryBuilder().select('1').from('ledger_members', 'm').where('m.user_id=:userId', { userId }).getRawOne()) {
      return
    }
    await createLedgerRows(db, userId, { name: '我的账本', template: 'daily' })
  },
  async deactivated({ db, userId }) {
    await db.createQueryBuilder().update('ledger_rules').set({ enabled: false }).where('created_by=:userId', { userId }).execute()
  },
}
