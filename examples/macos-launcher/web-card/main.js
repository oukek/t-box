/* global ark */
export function search(query, context) {
  const name = query.trim() || '方舟'
  return {
    view: ark.html(''),
    state: { name, theme: context.state.theme === 'blue' ? 'green' : 'blue' },
    actions: [
      { id: 'copy', title: '复制名字', type: 'copy', value: name },
      { id: 'switch', title: '换个配色', type: 'callback' },
    ],
  }
}
