import { dayjs } from '@t-box/time-contracts'

function eventText(text: string) {
  if (text.length <= 100) {
    return { title: text }
  }
  const title = text.slice(0, 100).replace(/[\uD800-\uDBFF]$/, '')
  return { title, description: text }
}

// Interpret only an explicit leading date and/or clock time. Keep the remaining
// text intact, and use wall-clock arithmetic just like the event editor.
export function quickEvent(input: string, today: string): { title: string, description?: string, start?: string, end?: string } {
  const source = input.trim()
  let title = source
  let date = dayjs.utc(today)
  const day = /^(今天|明天|后天|(?:本|下)?(?:周|星期)[一二三四五六日天]|\d{4}-\d{2}-\d{2})\s*/.exec(title)
  if (day) {
    const token = day[1]!
    const offset = ['今天', '明天', '后天'].indexOf(token)
    if (offset >= 0) {
      date = date.add(offset, 'day')
    } else if (token.includes('-')) {
      const parsed = dayjs.utc(token)
      if (!parsed.isValid() || parsed.format('YYYY-MM-DD') !== token || token < '1900-01-01') {
        return eventText(source)
      }
      date = parsed
    } else {
      const weekday = '一二三四五六日'.indexOf(token.slice(-1).replace('天', '日'))
      let days = weekday - (date.day() + 6) % 7
      if (token.startsWith('下') || (!token.startsWith('本') && days < 0)) {
        days += 7
      }
      date = date.add(days, 'day')
    }
    title = title.slice(day[0].length)
  }
  let hour = 9
  let minute = 0
  const clock = /^(凌晨|早上|上午|中午|下午|晚上)?\s*(\d{1,2})\s*(?:[:：](\d{2})(?!\d)|[点时](?:\s*(半|\d{1,2})分?)?(?!\d))\s*/.exec(title)
  if (clock) {
    const period = clock[1] ?? ''
    hour = Number(clock[2])
    minute = clock[4] === '半' ? 30 : Number(clock[3] || clock[4] || 0)
    if (hour > 23 || minute > 59 || (period && hour > 12) || (period === '晚上' && hour === 12)) {
      return eventText(source)
    }
    if ((['下午', '晚上'].includes(period) && hour < 12) || (period === '中午' && hour >= 1 && hour <= 6)) {
      hour += 12
    } else if (period === '凌晨' && hour === 12) {
      hour = 0
    }
    title = title.slice(clock[0].length)
  }
  const start = date.hour(hour).minute(minute)
  return {
    ...eventText(title.trim()),
    start: start.format('YYYY-MM-DDTHH:mm'),
    end: start.add(1, 'hour').format('YYYY-MM-DDTHH:mm'),
  }
}
