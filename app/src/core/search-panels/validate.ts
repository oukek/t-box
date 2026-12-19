import type { SearchPanel } from '@t-box/app-contracts'

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,64}$/.test(v) && !Object.hasOwn(Object.prototype, v)
const text = (v: unknown, limit = 2048): v is string => typeof v === 'string' && v.length <= limit
const only = (v: object, keys: string[]) => Object.keys(v).every((key) => keys.includes(key))
export function validFields(value: unknown, keys?: Set<string>): value is Record<string, string> {
  return object(value) && Object.keys(value).length <= 12 && Object.entries(value).every(([k, v]) =>
    identifier(k) && text(v) && (!keys || keys.has(k)))
}

/** Render only the bounded vocabulary supported by both the browser and AppKit. */
export function validPanel(value: unknown): value is SearchPanel {
  if (!object(value) || !only(value, ['view', 'primary', 'alternate', 'actions'])) {
    return false
  }
  const actions = new Set<string>()
  const fields = new Set<string>()
  if (value.actions !== undefined) {
    if (!Array.isArray(value.actions) || value.actions.length > 32) {
      return false
    }
    for (const entry of value.actions) {
      if (!object(entry) || !identifier(entry.id) || actions.has(entry.id) || !text(entry.title, 48) || !entry.title.trim()) {
        return false
      }
      const keys = ['id', 'title', 'type']
      switch (entry.type) {
        case 'open':
          if ((entry.params !== undefined && !validFields(entry.params)) || (entry.quick !== undefined && typeof entry.quick !== 'boolean')) {
            return false
          }
          keys.push('params', 'quick')
          break
        case 'copy':
        case 'fill':
          if (!text(entry.value, entry.type === 'fill' ? 2000 : 8192) || (entry.type === 'copy' && !entry.value)) {
            return false
          }
          keys.push('value')
          break
        case 'close':
        case 'callback': break
        default: return false
      }
      if (!only(entry, keys)) {
        return false
      }
      actions.add(entry.id)
    }
  }
  const action = (id: unknown) => typeof id === 'string' && actions.has(id)
  let remaining = 100
  function node(item: unknown, depth: number): boolean {
    if (!object(item) || depth > 8 || --remaining < 0) {
      return false
    }
    const { kind, children } = item
    switch (kind) {
      case 'column':
      case 'split':
      case 'row':
      case 'list':
      case 'card':
        return only(item, ['kind', 'children']) && Array.isArray(children) &&
          children.length > 0 && (kind !== 'row' || children.length <= 8) &&
          (kind !== 'split' || children.length === 2) && children.every((child) => node(child, depth + 1))
      case 'text':
        return only(item, ['kind', 'text', 'style']) && text(item.text) &&
          (item.style === undefined || ['title', 'body', 'accent', 'caption'].includes(item.style as string))
      case 'button':
        return only(item, ['kind', 'text', 'action']) && text(item.text, 48) && !!item.text.trim() && action(item.action)
      case 'result':
      case 'item':
        return only(item, ['kind', 'text', 'value', 'action']) && text(item.text) && text(item.value) &&
          (item.action === undefined || action(item.action))
      case 'field':
        if (!only(item, ['kind', 'text', 'value', 'id']) || !identifier(item.id) || fields.has(item.id) || fields.size >= 12) {
          return false
        }
        fields.add(item.id)
        return text(item.text, 48) && (item.value === undefined || text(item.value))
      default: return false
    }
  }
  return (value.primary === undefined || action(value.primary)) && (value.alternate === undefined || action(value.alternate)) &&
    node(value.view, 0) && JSON.stringify(value).length <= 62000
}
