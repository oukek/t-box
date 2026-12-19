import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quickEvent } from '../src/quickEvent'

test('quick event keeps local wall time across day, week and year boundaries', () => {
  assert.deepEqual(quickEvent(' 明天 23:30 跨年 ', '2026-12-30'), { title: '跨年', start: '2026-12-31T23:30', end: '2027-01-01T00:30' })
  assert.deepEqual(quickEvent('下周一下午3点半 讨论预算', '2026-12-18'), { title: '讨论预算', start: '2026-12-21T15:30', end: '2026-12-21T16:30' })
  assert.equal(quickEvent('本周一 上午 10 点 开会', '2026-12-18').start, '2026-12-14T10:00')
  assert.equal(quickEvent('星期天凌晨12点上线', '2026-12-18').start, '2026-12-20T00:00')
  assert.equal(quickEvent('明天中午11点吃饭', '2026-12-18').start, '2026-12-19T11:00')
  assert.equal(quickEvent('周六中午1点碰面', '2026-12-18').start, '2026-12-19T13:00')
  assert.equal(quickEvent('2028-02-29 18：05 出发', '2026-12-18').start, '2028-02-29T18:05')
})

test('ambiguous dates and long descriptions stay editable without losing text', () => {
  const today = '2026-12-18'
  for (const title of ['2027-02-29 聚会', '明天25点出发', '后天11:61 催款', '1899-12-31 返程', '明天晚上12点上线']) {
    assert.deepEqual(quickEvent(title, today), { title })
  }
  assert.equal(quickEvent('项目 12:30 开会', today).title, '项目 12:30 开会')
  const long = '文'.repeat(99) + '🍊客户回访'
  assert.equal(quickEvent(long, today).title, '文'.repeat(99))
  assert.equal(quickEvent(long, today).description, long)
})
