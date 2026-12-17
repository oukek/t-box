import type { ApplicationSearchProvider } from '@t-box/app-server-sdk'
import type { CalendarService } from './service.js'

export function calendarSearchProvider(service: CalendarService): ApplicationSearchProvider {
  return {
    appId: 'calendar',
    permission: 'api.request',
    async find(query, limit, { userId, signal }) {
      signal.throwIfAborted()
      return (await service.events(userId, query)).slice(0, limit).map((event) => ({
        id: event.id,
        title: event.title,
        detail: event.start.slice(0, 10),
      }))
    },
    async resolve(id, { userId, signal }) {
      signal.throwIfAborted()
      const event = await service.get(userId, id)
      return { eventId: event.id, date: event.start.slice(0, 10) }
    },
  }
}
