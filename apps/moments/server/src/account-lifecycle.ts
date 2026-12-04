import type { ApplicationAccountLifecycle } from '@t-box/server-foundation/account-lifecycle'

export const accountLifecycle: ApplicationAccountLifecycle = {
  appId: 'moments',
  async deactivated({ db, subject }) {
    await db.createQueryBuilder().update('moments_owners').set({ active: false, generation: () => 'generation+1' }).where('subject=:subject AND active=1', { subject }).execute()
    await db.createQueryBuilder().delete().from('moments_shares').where('subject=:subject', { subject }).execute()
  },
}
