import type { SearchPanelAction, SearchPanelNode } from '@t-box/app-contracts'
import type { ShellSearchPanel } from '@t-box/app-shell-sdk'
import type { Block, Saved } from '@t-box/notes-contracts'
import { manifest, NotesError } from '@t-box/notes-contracts'
import { quickNote } from './quickNote'

interface Title { id: string, title: string, updated: string, pinned: boolean }
interface Reading { id: string, title: string, updated: string, blocks: Pick<Block, 'kind' | 'text' | 'checked'>[] }
interface Titles { version: number, titles: Title[], more: boolean }
interface Legacy { rows: Saved[], next: string | null, version: number }

function format(date: string) {
  const time = new Date(date)
  return Number.isFinite(+time) ? `${time.getMonth() + 1} 月 ${time.getDate()} 日` : ''
}

function paragraphs(note: Reading) {
  let sequence = 0
  const text = note.blocks.map((block) => {
    if (block.kind !== 'number') {
      sequence = 0
    }
    switch (block.kind) {
      case 'image': return '〔图片 · 在备忘录中查看〕'
      case 'check': return (block.checked ? '☑ ' : '☐ ') + block.text
      case 'bullet': return '• ' + block.text
      case 'number': return ++sequence + '. ' + block.text
      case 'heading': return '\n' + block.text + '\n'
      default: return block.text
    }
  }).join('\n').trim()
  return text.match(/[\s\S]{1,1000}/gu) ?? ['暂无正文']
}

const panel: ShellSearchPanel = {
  previewOnSelect: true,
  menu: { island: { label: '备忘录', symbol: 'note', accepts: ['text'] } },
  islandRole: 'notes',
  selectionOnly: true,
  usesApi: true,
  async render(request) {
    const { api, action, memory, signal, surface, size, query } = request
    const compact = surface === 'island' && size === 'compact'
    if (surface === 'island' && (query === 'compose' || !!query || action === 'new-note' || action === 'save-note')) {
      return quickNote(request)
    }
    const children: SearchPanelNode[] = []
    const actions: SearchPanelAction[] = []
    function button(id: string, text: string): SearchPanelNode {
      actions.push({ id, title: text, type: 'callback' })
      return { kind: 'button', text, action: id }
    }
    const view = { kind: 'column' as const, children }
    const open = (id?: string) => {
      actions.push({ id: 'open', type: 'open', title: '打开备忘录', params: id ? { noteId: id } : {} })
      return { panel: { view, actions, primary: 'open' } }
    }
    const read = action?.startsWith('read-') ? action.slice(5) : undefined
    const offset = Number(memory.get('page') ?? 0)
    const page = Math.max(0, offset + (action === 'next' ? 1 : action === 'previous' ? -1 : 0))
    if (!api) {
      children.push({ kind: 'text', text: '请登录并联网后查看备忘录', style: 'caption' })
      return open()
    }
    try {
      if (read || action === 'more-text' || action === 'less-text') {
        let id = memory.get('id')
        let index = Number(memory.get('index') ?? 0) + (action === 'more-text' ? 1 : -1)
        if (read) {
          const result = await api.invoke<{ note: Reading | null } | Legacy>('list', { preview: 'read', id: read }, { signal })
          const legacy = 'rows' in result ? result.rows.find(({ item }) => item.id === read && item.kind === 'note' && !item.deleted) : undefined
          const note = 'note' in result ? result.note : legacy?.item.kind === 'note' ? { ...legacy.item, updated: legacy.updated } : undefined
          signal.throwIfAborted()
          if (!note || note.id !== read) {
            children.push({ kind: 'text', text: '这篇备忘录已移除或不可用' }, button('back', '返回列表'))
            return open()
          }
          memory.set('id', note.id)
          memory.set('title', note.title.trim() || '无标题备忘录')
          memory.set('body', JSON.stringify(paragraphs(note)))
          id = note.id
          index = 0
        }
        const pages = JSON.parse(memory.get('body') ?? '[]') as string[]
        if (!id || pages[index] === undefined) {
          throw NotesError.NOTES_CONFLICT()
        }
        memory.set('index', String(index))
        children.push({ kind: 'row', children: [
          { kind: 'text', text: memory.get('title')!, style: 'title' },
          button('back', '返回列表'),
          { kind: 'button', text: '打开原文', action: 'open', style: 'accent' },
        ] }, { kind: 'text', text: pages[index]! })
        if (pages.length > 1) {
          const navigation: SearchPanelNode[] = [{ kind: 'text', text: `${index + 1} / ${pages.length}`, style: 'caption' }]
          if (index) {
            navigation.push(button('less-text', '上一页'))
          }
          if (index < pages.length - 1) {
            navigation.push(button('more-text', '下一页'))
          }
          children.push({ kind: 'row', children: navigation })
        }
        return open(id)
      }
      memory.delete('body')
      const result = await api.invoke<Titles | Legacy>('list', {
        preview: 'titles',
        page,
        version: page && memory.has('version') ? Number(memory.get('version')) : undefined,
      }, { signal })
      signal.throwIfAborted()
      // During a rolling update an earlier server may still return a regular list page.
      const titles = 'titles' in result
        ? result.titles
        : result.rows.flatMap(({ item, updated }) =>
            item.kind === 'note' && !item.deleted ? [{ id: item.id, updated, title: item.title, pinned: item.pinned }] : [],
          ).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated.localeCompare(a.updated)).slice(0, 8)
      memory.set('version', String(result.version))
      memory.set('page', String(page))
      const heading: SearchPanelNode[] = surface === 'island' ? [] : [{ kind: 'text', text: '备忘录', style: 'title' }, button('reload', '刷新')]
      if (surface === 'island') {
        heading.push(button('new-note', '速记'))
      }
      if (page > 0) {
        heading.push(button('previous', '上一页'))
      }
      if ('more' in result && result.more) {
        heading.push(button('next', '下一页'))
      }
      if (!compact) {
        children.push({ kind: 'row', children: heading })
      }
      if (titles.length) {
        children.push({ kind: 'list', children: titles.slice(0, compact ? 5 : 8).map((note) => {
          const id = 'read-' + note.id
          actions.push({ id, type: 'callback', title: '查看内容' })
          return { kind: 'item', text: note.title.trim() || '无标题备忘录', value: (note.pinned ? '置顶 · ' : '') + format(note.updated), action: id }
        }) })
      } else {
        children.push({ kind: 'text', text: '还没有备忘录', style: 'caption' })
      }
    } catch (error) {
      signal.throwIfAborted()
      memory.clear()
      const conflict = (error as { code?: string }).code === 'NOTES_CONFLICT'
      children.push({ kind: 'text', text: conflict ? '备忘录已有更新，请重新读取' : '暂时无法读取备忘录，请检查网络或应用权限' }, button('reload', '重新读取'))
    }
    return open()
  },
}

export const notesSearch = { appId: manifest.id, panel }
