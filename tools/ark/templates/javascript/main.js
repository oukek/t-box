/// <reference path="./sdk/ark.d.ts" />
/* global ark */

/** @type {Ark.Search} */
export function search(query, context) {
  const source = context.fields.text ?? query
  const value = context.action === 'upper' ? source.toUpperCase() : source
  ark.log('字符数', Array.from(value).length)
  const input = ark.utf8Length(source) <= 8192
    ? ark.field('text', '原文', source)
    : ark.text('原文较长，可在搜索框编辑', 'caption')
  const result = ark.utf8Length(value) <= 8192
    ? ark.result('处理结果', value, 'copy')
    : ark.text('结果超过 8 KiB，可复制完整内容', 'caption')
  return {
    view: ark.column(input, value ? result : ark.text('请输入文本', 'caption')),
    actions: value
      ? [
          { id: 'copy', title: '复制结果', type: 'copy', value },
          { id: 'upper', title: '转大写', type: 'callback' },
        ]
      : [{ id: 'upper', title: '转大写', type: 'callback' }],
    primary: value ? 'copy' : 'upper',
    alternate: 'upper',
  }
}
