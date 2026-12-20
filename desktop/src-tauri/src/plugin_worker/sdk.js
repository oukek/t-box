// The worker evaluates this file to obtain an immutable SDK factory.
Object.freeze((capture) => {
  // Capture is private to the SDK and only exists in an explicit debug run.
  // Do not evaluate getters or stringify application data in normal sessions.
  let count = 0
  const stringify = JSON.stringify
  const logger = (level) => (...args) => {
    if (!capture || count >= 32) {
      return
    }
    count++
    let message = ''
    for (const value of args) {
      try {
        const part = typeof value === 'string' ? value : stringify(value) ?? String(value)
        message += (message ? ' ' : '') + part.slice(0, 2048).replace(/[\uD800-\uDBFF]$/, '')
      } catch {
        message += ' [unserializable]'
      }
      if (message.length >= 2048) {
        break
      }
    }
    try {
      capture(level, message)
    } catch {
      // Invalid strings must never prevent the panel from rendering.
    }
  }
  const info = logger('info')
  globalThis.console = Object.freeze({
    log: info,
    info,
    debug: logger('debug'),
    warn: logger('warn'),
    error: logger('error'),
  })
  const group = (kind) => (...children) => ({ kind, children: children.flat().filter(Boolean) })
  globalThis.ark = Object.freeze({
    log: info,
    utf8Length(value) {
      let size = 0
      for (const char of value) {
        const point = char.codePointAt(0)
        size += point <= 0x7F ? 1 : point <= 0x7FF ? 2 : point <= 0xFFFF ? 3 : 4
      }
      return size
    },
    column: group('column'),
    row: group('row'),
    card: group('card'),
    split: group('split'),
    list: group('list'),
    grid: (columns, ...children) => ({ ...group('grid')(...children), columns }),
    clock: (text, zone, style = 'body') => ({ kind: 'clock', text: String(text), zone, style }),
    text: (text, style = 'body') => ({ kind: 'text', text: String(text), style }),
    button: (title, action, style, detail, marked) => ({ kind: 'button', text: title, action, style, detail, marked }),
    field: (id, label, value = '') => ({ kind: 'field', id, text: label, value }),
    result: (text, value, action) => ({ kind: 'result', text: String(text), value: String(value), action }),
    item: (text, value, action, checked) => ({ kind: 'item', text: String(text), value: String(value), action, checked }),
    html: (source) => ({ kind: 'html', text: source }),
  })
  return async (plugin, input) => {
    if (input.action && typeof plugin.onAction === 'function') {
      return plugin.onAction(input.action, input)
    }
    return plugin.search(input.query, input)
  }
})
