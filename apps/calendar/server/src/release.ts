import type { AppRelease } from '@t-box/app-contracts'
import { calendarManifest } from '@t-box/calendar-contracts'

export const calendarRelease: AppRelease = {
  appId: 'calendar',
  releaseId: `calendar-${calendarManifest.version}-web`,
  manifest: calendarManifest,
  protocol: 1,
  kind: 'system',
  platforms: ['web', 'android', 'ios'],
  runtime: { type: 'web', entryUrl: 'http://localhost:5178/', integrity: 'sha256-' + '0'.repeat(64) },
  backend: { type: 'none', binding: '' },
  permissions: ['api.request', 'storage', 'device.reminders', 'calendar.create-event'],
  actions: [{
    id: 'create-event',
    title: '创建日程',
    description: '创建单次日程，不设置提醒。',
    version: 1,
    effect: 'write',
    crossApplication: true,
    background: false,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'start', 'end', 'timezone'],
      properties: {
        title: { type: 'string', title: '标题', maxLength: 100 },
        start: { type: 'string', title: '开始时间', description: 'YYYY-MM-DDTHH:mm' },
        end: { type: 'string', title: '结束时间', description: 'YYYY-MM-DDTHH:mm' },
        timezone: { type: 'string', title: '时区', description: 'IANA 时区' },
      },
    },
  }],
  clientTools: ['calendar_confirm', 'calendar_reminders_sync'],
  defaultInstalled: true,
  guestAccess: 'local',
}
