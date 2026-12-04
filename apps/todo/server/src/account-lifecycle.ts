import type { ApplicationAccountLifecycle } from '@t-box/server-foundation/account-lifecycle'

export const accountLifecycle: ApplicationAccountLifecycle = {
  appId: 'todo',
  async deactivated({ db, subject }) {
    await db.createQueryBuilder().update('todo_owners').set({ active: false, generation: () => 'generation+1' }).where('subject=:subject AND active=1', { subject }).execute()
  },
}
