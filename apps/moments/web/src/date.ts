const formatter = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', timeZone: 'UTC' })

export function displayDate(value: string) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? formatter.format(time) : value
}
