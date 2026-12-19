/* global ark */
function show(text, mode) {
  const result = (mode === 'upper' ? text.toUpperCase() : text.trim().replace(/\s+/g, ' '))
  const editable = ark.utf8Length(text) <= 8192
  const summary = ark.utf8Length(result) > 8192
    ? ark.text('结果较长，可复制完整内容', 'caption')
    : ark.result('处理结果', result, 'copy')
  return {
    view: ark.column(
      editable ? ark.field('text', '原文', text) : ark.text('原文较长，已加载完整文本', 'caption'),
      ark.row(ark.button('整理空格', 'trim'), ark.button('转大写', 'upper'), ark.button('打开文本', 'read')),
      result ? summary : ark.text('输入内容后选择处理方式', 'caption'),
    ),
    state: editable ? {} : { original: text },
    primary: 'copy',
    alternate: 'upper',
    actions: [
      { id: 'copy', type: 'copy', title: '复制结果', value: result },
      { id: 'trim', type: 'callback', title: '整理空格' },
      { id: 'upper', type: 'callback', title: '转大写' },
      { id: 'read', type: 'file', title: '打开文本' },
    ],
  }
}
export function search(query, context) {
  return show(query, context.storage.mode)
}
export function onAction(action, context) {
  const mode = action === 'read' ? context.storage.mode : action
  const text = action === 'read' ? context.data : context.fields.text ?? context.state.original ?? context.query
  const output = show(text, mode)
  if (context.permissions.includes('storage.local') && mode) {
    output.storage = { mode }
  }
  return output
}
