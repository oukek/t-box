import type { NotificationSource } from '@t-box/server-foundation/notification-source'
import type { TimeService } from './service.js'

export function timeNotifications(service: TimeService): NotificationSource {
  return {
    appId: 'time',
    async available(userId, { timerId }) {
      return !timerId || (await service.list(userId)).timers.some((timer) => timer.id === timerId)
    },
    async reminders(userId) {
      const { timers } = await service.list(userId)
      return timers.filter((timer) => timer.deadline && ['running', 'completed'].includes(timer.status)).map((timer) => ({
        key: `time:${timer.id}:${timer.deadline}`,
        at: timer.deadline!,
        title: timer.label,
        body: '倒计时已结束',
        destination: { appId: 'time', params: { tab: 'timers', timerId: timer.id } },
      }))
    },
  }
}
