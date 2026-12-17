import type { NotificationSource } from '@t-box/server-foundation/notification-source'
import type { CalendarService } from './service.js'

export function calendarNotifications(service: CalendarService): NotificationSource {
  return {
    appId: 'calendar',
    async available(userId, { eventId }) {
      if (!eventId) {
        return true
      }
      try {
        await service.get(userId, eventId)
        return true
      } catch (error) {
        if ((error as { code?: string }).code === 'CALENDAR_EVENT_NOT_FOUND') {
          return false
        }
        throw error
      }
    },
    reminders: async (userId, since) => (await service.reminders(userId, 'Asia/Shanghai', since)).reminders,
  }
}
