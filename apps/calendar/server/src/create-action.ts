import type { ApplicationWriteAction } from '@t-box/app-server-sdk'
import type { EntityManager } from 'typeorm'
import type { CalendarService } from './service.js'
import { calendarObject, parseCalendarEvent } from '@t-box/calendar-contracts'
import { temporalDomain } from '@t-box/server-foundation/persistence/errors'

export function calendarCreateAction(service: CalendarService): ApplicationWriteAction<EntityManager> {
  return {
    appId: 'calendar',
    actionId: 'create-event',
    version: 1,
    async execute(args, { userId, transaction }) {
      const input = temporalDomain(() => parseCalendarEvent({
        ...calendarObject(args, ['title', 'start', 'end', 'timezone']),
        description: '',
        location: '',
        kind: 'event',
        color: 'teal',
        allDay: false,
        recurrence: { frequency: 'none', interval: 1, weekdays: [], until: null, monthPolicy: 'skip' },
        reminders: [],
      }))
      const event = await service.insertEvent(transaction, userId, input)
      return { eventId: event.id }
    },
  }
}
