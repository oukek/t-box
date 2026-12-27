import type { SearchPanel, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { Note } from '@t-box/notes-contracts'

interface Attempt { value: string, key: string, item: Note }
const attempts = new WeakMap<object, Attempt>()

function makeAttempt(value: string): Attempt {
  const lines = value.trim().split(/\r?\n/)
  const title = lines[0]!.trim()
  const wholeTitle = title.length <= 100
  return {
    value,
    key: crypto.randomUUID(),
    item: {
      kind: 'note',
      id: crypto.randomUUID(),
      folder: '',
      deleted: false,
      pinned: false,
      title: wholeTitle ? title : Array.from(title).slice(0, 60).join(''),
      blocks: [{ kind: 'paragraph', text: wholeTitle && lines.length > 1 ? lines.slice(1).join('\n') : value.trim(), id: crypto.randomUUID(), checked: false }],
    },
  }
}

export async function quickNote({ api, fields, action, signal, memory, retryScope, query }: Parameters<ShellSearchPanel['render']>[0]) {
  const scope = retryScope ?? memory
  // Never expose an old submission to a fresh renderer. The native editor restores
  // its own draft, and only another explicit save of the same text can reuse the key.
  const value = fields.note ?? (query === 'compose' ? '' : query)
  const children: SearchPanelNode[] = [{ kind: 'field', text: '记下想法，第一行作为标题', id: 'note', value }]
  const panel: SearchPanel = {
    view: { kind: 'column', children },
    primary: 'save-note',
    actions: [{ id: 'save-note', type: 'callback', title: '保存' }, { id: 'dismiss', type: 'close', title: '取消' }],
  }
  if (action === 'save-note') {
    const previous = attempts.get(scope)
    if (!value.trim()) {
      children.push({ kind: 'text', text: '请先输入内容', style: 'caption' })
    } else if (!api) {
      children.push({ kind: 'text', text: '请联网登录后保存', style: 'caption' })
    } else {
      const attempt = previous?.value === value ? previous : makeAttempt(value)
      attempts.set(scope, attempt)
      try {
        await api.invoke('save', { item: attempt.item, revision: 0 }, { signal, idempotencyKey: attempt.key })
        signal.throwIfAborted()
        if (attempts.get(scope) === attempt) {
          attempts.delete(scope)
        }
        const saved: SearchPanel = {
          view: { kind: 'column', children: [
            { kind: 'text', style: 'accent', text: '已保存到备忘录' },
            { kind: 'item', text: attempt.item.title, value: '打开', action: 'open' },
            { kind: 'button', text: '再记一条', action: 'new-note' },
          ] },
          actions: [{ id: 'open', type: 'open', title: '打开备忘录', params: { noteId: attempt.item.id } }, { id: 'new-note', type: 'callback', title: '再记一条' }],
        }
        return { panel: saved }
      } catch {
        signal.throwIfAborted()
        children.push({ kind: 'text', text: '暂未确认保存结果，内容已保留，可重试', style: 'caption' })
      }
    }
  }
  children.push({ kind: 'row', children: [
    { kind: 'button', text: '取消', action: 'dismiss' },
    { kind: 'button', text: '保存', style: 'primary', action: 'save-note' },
  ] })
  return {
    panel,
    async accepted(id: string) {
      if (id === 'dismiss') {
        attempts.delete(scope)
      }
    },
  }
}
