export interface ApplicationCommand {
  id: string
  title: string
  shortcut?: string
}
export interface CommandConflict {
  id: string
  reason: 'reserved' | 'duplicate'
}

// Both sides of the iframe boundary use the same focus and composition policy.
export function applicationShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.ctrlKey === event.metaKey) {
    return
  }
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  const shortcut = `Mod+${event.shiftKey ? 'Shift+' : ''}${key}`
  if (shortcut !== 'Mod+S' && event.composedPath().some((node) =>
    node instanceof HTMLElement && (node.isContentEditable || node.matches('input,textarea,select,[role=textbox],[role=searchbox],[role=combobox]')))) {
    return
  }
  return shortcut
}
