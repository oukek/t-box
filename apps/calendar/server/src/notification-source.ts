import type { NotificationSource } from '@t-box/server-foundation/notification-source'
import type { CalendarService } from './service.js'

export function calendarNotifications(service: CalendarService): NotificationSource {
  return { appId: 'calendar', reminders: async (userId, since) => (await service.reminders(userId, 'Asia/Shanghai', since)).reminders }
}
