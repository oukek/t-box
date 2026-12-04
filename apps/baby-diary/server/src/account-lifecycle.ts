import type { ApplicationAccountLifecycle } from '@t-box/server-foundation/account-lifecycle'

export const accountLifecycle: ApplicationAccountLifecycle = {
  appId: 'baby-diary',
  async deactivated({ db, subject }) {
    await db.createQueryBuilder().update('baby_diary_actors').set({ active: false, generation: () => 'generation+1' }).where('subject=:subject AND active=1', { subject }).execute()
  },
}
