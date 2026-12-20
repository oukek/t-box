import type { ApplicationAccountLifecycle } from '@t-box/server-foundation/account-lifecycle'
import type { EntityManager } from 'typeorm'
import { accountLifecycle as babyDiary } from '@t-box/baby-diary-server'
import { accountLifecycle as calculator } from '@t-box/calculator-server'
import { accountLifecycle as calendar } from '@t-box/calendar-server'
import { accountLifecycle as converter } from '@t-box/converter-server'
import { accountLifecycle as ledger } from '@t-box/ledger-server'
import { accountLifecycle as moments } from '@t-box/moments-server'
import { accountLifecycle as notes } from '@t-box/notes-server'
import { accountLifecycle as shopTools } from '@t-box/shop-tools-server'
import { accountLifecycle as time } from '@t-box/time-server'
import { accountLifecycle as todo } from '@t-box/todo-server'
import { accountLifecycle as whiteboard } from '@t-box/whiteboard-server'
import { digest } from '../admin/crypto.js'

/** Trusted composition, independent of current installation state: uninstalled apps retain data. */
export const accountLifecycles: readonly ApplicationAccountLifecycle[] = [babyDiary, ledger, moments, notes, shopTools, todo, calculator, converter, calendar, time, whiteboard]
export async function dispatchAccountLifecycle(event: 'registered' | 'deactivated', db: EntityManager, userId: string, handlers = accountLifecycles) {
  for (const handler of handlers) {
    const effect = handler[event]
    if (typeof effect === 'function') {
      await effect({ db, userId, subject: digest(`${handler.appId}:${userId}`) })
    }
  }
}
