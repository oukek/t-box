import { defineApiErrors } from '@t-box/errors'

export const MomentsError = defineApiErrors({
  MOMENTS_INVALID: { statusCode: 400, message: '片段格式或长度不正确' },
  MOMENTS_CONFLICT: { statusCode: 409, message: '内容已经变化，请重新读取后再试' },
  MOMENTS_INSTALLATION: { statusCode: 403, message: '应用安装状态已变化，请重新打开片刻' },
  MOMENTS_SHARE_UNAVAILABLE: { statusCode: 404, message: '分享码无效、内容已更新或分享已结束' },
  MOMENTS_LOCKED: { statusCode: 403, message: '请先解锁' },
})
export interface Passage {
  date: string
  text: string
  photos: string[]
}
export interface Note {
  kind: 'note'
  person: string
  place: string
  first: Passage
  later: Passage[]
}
export interface Story {
  kind: 'story'
  title: string
  entries: string[]
}
export type Content = Note | Story
export interface Envelope {
  salt: string
  iv: string
  cipher: string
}
export type Item = { id: string, kind: Content['kind'] } & (
  { locked: true, box: Envelope } | { locked: false, content: Content }
)
export interface Saved {
  item: Item
  revision: number
}
export interface SharedPage {
  title: string
  count: number
  note: Note
}
export const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
export function validateItem(item: Item) {
  function check(ok: unknown): asserts ok {
    if (!ok) {
      throw MomentsError.MOMENTS_INVALID()
    }
  }
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.length <= max
  const keys = (o: object, allowed: string[]) =>
    Object.keys(o).every((k) => allowed.includes(k))
  check(item && validId(item.id) && ['note', 'story'].includes(item.kind))
  if (new TextEncoder().encode(JSON.stringify(item)).length >= 820000) {
    throw MomentsError.MOMENTS_INVALID('这一笔的文字和照片已达容量上限，请减少照片，或另记一笔并收入同一个故事')
  }
  if (item.locked === true) {
    check(
      keys(item, ['id', 'kind', 'locked', 'box']) &&
      item.box &&
      keys(item.box, ['salt', 'iv', 'cipher']),
    )
    const base64 = (v: unknown) =>
      typeof v === 'string' &&
      /^[A-Z0-9+/]+={0,2}$/i.test(v) &&
      v.length % 4 === 0
    check(
      base64(item.box.salt) &&
      item.box.salt.length === 24 &&
      base64(item.box.iv) &&
      item.box.iv.length === 16 &&
      base64(item.box.cipher),
    )
    return
  }
  check(
    item.locked === false && keys(item, ['id', 'kind', 'locked', 'content']),
  )
  const c = item.content
  check(c && c.kind === item.kind)
  if (c.kind === 'story') {
    check(
      keys(c, ['kind', 'title', 'entries']) &&
      text(c.title, 100) &&
      c.title.trim() &&
      Array.isArray(c.entries) &&
      c.entries.length <= 200 &&
      c.entries.every(validId) &&
      new Set(c.entries).size === c.entries.length,
    )
    return
  }
  check(
    keys(c, ['kind', 'person', 'place', 'first', 'later']) &&
    text(c.person, 80) &&
    text(c.place, 80) &&
    Array.isArray(c.later) &&
    c.later.length <= 80,
  )
  for (const p of [c.first, ...c.later]) {
    check(
      p &&
      keys(p, ['date', 'text', 'photos']) &&
      /^\d{4}-\d\d-\d\d$/.test(p.date) &&
      !Number.isNaN(Date.parse(p.date)) &&
      new Date(p.date).toISOString().startsWith(p.date),
    )
    check(
      text(p.text, 12000) &&
      Array.isArray(p.photos) &&
      p.photos.length <= 6 &&
      (p.text.trim() || p.photos.length),
    )
    check(
      p.photos.every(
        (photo) =>
          typeof photo === 'string' &&
          /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(photo),
      ),
    )
  }
}
