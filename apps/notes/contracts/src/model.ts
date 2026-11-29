import { defineApiErrors } from '@t-box/errors'

export const NotesError = defineApiErrors({
  NOTES_INVALID: { statusCode: 400, message: '笔记内容无效' },
  NOTES_CONFLICT: { statusCode: 409, message: '其他窗口已修改这条记录，请保存副本或重新读取' },
  NOTES_INSTALLATION: { statusCode: 403, message: '请从方舟重新打开备忘录' },
})

export type TextKind = 'paragraph' | 'heading' | 'bold' | 'bullet' | 'number' | 'check'
export interface Block {
  id: string
  kind: TextKind | 'image'
  text: string
  checked: boolean
  src?: string
}
export interface Note {
  id: string
  kind: 'note'
  title: string
  folder: string
  pinned: boolean
  deleted: boolean
  blocks: Block[]
}
export interface Folder { id: string, kind: 'folder', title: string }
export type Item = Note | Folder
export interface Saved { item: Item, revision: number, updated: string }

const uuid = (id: unknown) => typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id)
export function validate(value: unknown): Item {
  const item = value as Item
  const invalid = () => {
    throw NotesError.NOTES_INVALID()
  }
  if (!item || !uuid(item.id) || typeof item.title !== 'string' || item.title.length > 300) {
    return invalid()
  }
  if (item.kind === 'folder') {
    if (!item.title.trim() || item.title.length > 60) {
      return invalid()
    }
    return { kind: 'folder', id: item.id, title: item.title.trim() }
  }
  if (item.kind !== 'note' || (item.folder !== '' && !uuid(item.folder)) ||
    typeof item.pinned !== 'boolean' || typeof item.deleted !== 'boolean' || !Array.isArray(item.blocks) || item.blocks.length > 2000) {
    return invalid()
  }
  if (new TextEncoder().encode(JSON.stringify(item)).length > 800000) {
    throw NotesError.NOTES_INVALID('这篇笔记已达容量上限，请缩小图片或另建笔记')
  }
  const ids = new Set<string>()
  for (const block of item.blocks) {
    if (!block || !uuid(block.id) || ids.has(block.id) || typeof block.checked !== 'boolean' || typeof block.text !== 'string' ||
      !['paragraph', 'heading', 'bold', 'bullet', 'number', 'check', 'image'].includes(block.kind)) {
      return invalid()
    }
    if (block.kind === 'image' ? typeof block.src !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(block.src) : block.src !== undefined) {
      return invalid()
    }
    ids.add(block.id)
  }
  return item
}
