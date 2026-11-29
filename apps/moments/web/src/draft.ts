import type { Item, Note } from '@t-box/moments-contracts'
import { seal } from './privacy'

// Each top-level tab keeps its own unfinished note, scoped to the SDK account.
// Protected notes are only recoverable after the writer confirms a passphrase.
export function noteDraft(subject: string) {
  const key = 'moments.draft.' + subject
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancel() {
    generation++
    clearTimeout(timer)
  }
  function read(): Item | undefined {
    try {
      const raw = sessionStorage.getItem(key)
      return raw ? JSON.parse(raw) : undefined
    } catch {
      return undefined
    }
  }
  function remove() {
    cancel()
    try {
      sessionStorage.removeItem(key)
    } catch {
      /* Storage can be disabled. */
    }
  }
  function update(
    id: string,
    value: Note,
    locked: boolean,
    password: string,
    report: (message: string) => void,
  ) {
    cancel()
    const epoch = generation
    try {
      if (!value.first.text.trim() && !value.first.photos.length) {
        remove()
        return
      }
      const content: Note = JSON.parse(JSON.stringify(value))
      if (!locked) {
        sessionStorage.setItem(
          key,
          JSON.stringify({ id, kind: 'note', locked: false, content }),
        )
        return
      }
      const old = read()
      if (!old?.locked) {
        sessionStorage.removeItem(key)
      }
      if (!password) {
        return
      }
      timer = setTimeout(async () => {
        try {
          const box = await seal(id, content, password)
          if (epoch === generation) {
            sessionStorage.setItem(
              key,
              JSON.stringify({ id, kind: 'note', locked: true, box }),
            )
          }
        } catch {
          report('本机未能保存草稿，请在关闭之前保存片段')
        }
      }, 350)
    } catch {
      report('本机未能保存草稿，请在关闭之前保存片段')
    }
  }
  return { read, remove, update, cancel }
}
