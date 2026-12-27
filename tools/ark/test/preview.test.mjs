import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateManifest } from '../src/manifest.mjs'
import { allowedURL, renderHTML, validatePanel } from '../src/panel.mjs'
import { Simulation } from '../src/preview.mjs'
import { scenarios } from '../src/scenarios.mjs'

const permissions = ['network.get', 'file.read', 'clipboard.write', 'storage.local', 'application.open']
const plugin = { manifest: { permissions, domains: ['api.example.org'] } }
const text = { kind: 'text', text: 'abc' }
const base = {
  view: { kind: 'column', children: [text, { kind: 'field', text: '输入', id: 'value', value: 'abc' }] },
  actions: [
    { type: 'copy', id: 'copy', title: '复制', value: 'ok' },
    { type: 'callback', id: 'save', title: '保存' },
    { type: 'file', id: 'read', title: '读取' },
    { type: 'get', id: 'get', title: '获取', value: 'https://api.example.org/items' },
    { type: 'open', id: 'open', title: '打开', value: 'demo' },
  ],
  primary: 'save',
  alternate: 'copy',
  state: { page: 'first' },
}
const run = (_plugin, input) => ({ result: base, trace: { input } })
const reason = (code) => (error) => error.code === code

test('selection previews require a boolean and cannot claim a private clipboard trigger', () => {
  const manifest = { id: 'local.example', name: '示例', runtime: 'javascript', entry: 'main.js', version: '1.0.0', keyword: '示例' }
  for (const previewOnSelect of [true, false, undefined]) {
    assert.equal(validateManifest({ ...manifest, previewOnSelect }).previewOnSelect, previewOnSelect)
  }
  assert.throws(() => validateManifest({ ...manifest, previewOnSelect: 'yes' }), /布尔值/)
  for (const word of ['复制', '剪贴板', '剪切板', 'ClipBoard', 'COPY']) {
    assert.throws(() => validateManifest({ ...manifest, aliases: [word] }), /剪贴板/)
  }
})

test('a month grid can declare 31 inline actions, but footer, time zone and layout limits still apply', () => {
  const actions = Array.from({ length: 31 }, (_, i) => ({ type: 'callback', id: 'day-' + i, title: '选择' }))
  const clock = { kind: 'clock', text: '上海', zone: 'Asia/Shanghai', style: 'title' }
  const cells = actions.map(({ id }, i) => ({ kind: 'button', action: id, text: String(i + 1), style: 'quiet', detail: '', marked: !i }))
  const grid = { kind: 'grid', columns: 7, children: cells }
  const item = { kind: 'item', text: '待办', value: '今天', checked: false }
  validatePanel({ view: { kind: 'column', children: [clock, grid, item] }, actions })
  assert.throws(() => validatePanel({ view: clock, actions }), /底部操作/)
  assert.throws(() => validatePanel({ view: grid, actions: Array.from({ length: 65 }).fill(actions[0]) }), /64/)
  for (const view of [
    { ...grid, columns: 0 },
    { ...grid, columns: 2.5 },
    { ...grid, columns: 9 },
    { ...grid, children: [clock] },
    { ...grid, children: Array.from({ length: 57 }).fill(text) },
    { ...cells[0], marked: 1 },
    { ...cells[0], detail: '日'.repeat(25) },
    { ...cells[0], style: 'html' },
    { ...item, checked: 1 },
    { ...item, kind: 'result' },
    { ...clock, zone: 'Bad/Zone' },
    { ...clock, style: 'headline' },
    { kind: 'column', children: Array.from({ length: 9 }).fill(clock) },
  ]) {
    assert.throws(() => validatePanel({ view, actions: actions.slice(0, 1) }), /无效的面板节点/)
  }
})

test('HTML previews match one-pass native escaping and bound template expansion', () => {
  const raw = '🍎{{name}}/{{missing}}/{{name}}'
  assert.equal(renderHTML(raw, { name: '<{{missing}}>' }, ''), '🍎&lt;{{missing}}&gt;//&lt;{{missing}}&gt;')
  assert.equal(renderHTML('{{query}}:{{名字}}:{{constructor}}', { query: 'ignored', 名字: '小方' }, '"&\'<>'), '&quot;&amp;&#39;&lt;&gt;:小方:')
  assert.throws(() => renderHTML('{{q}}'.repeat(100), { q: '文'.repeat(500) }, ''), /128 KiB/)
  const html = '<p>{{query}}</p>'
  const page = { view: { kind: 'html', text: '' } }
  const result = scenarios({ ...plugin, html }, [
    { query: '<sample>', expect: { 'renderedHTML': '<p>&lt;sample&gt;</p>', 'view.text': '' } },
  ], () => ({ result: page }))
  assert.ok(result[0].ok, result[0].message)
  const session = new Simulation({ ...plugin, html }, { query: 'X' }, () => ({
    result: { view: { kind: 'html', text: '<b>{{query}}</b>' } },
  }))
  assert.equal(session.render().renderedHTML, '<b>X</b>')
})

test('the simulator validates rendered buttons, IDs, field count, layouts and byte limits', () => {
  assert.equal(validatePanel(base).value, 'abc')
  const invalid = [
    { actions: [base.actions[0], base.actions[0]], primary: 'copy' },
    { primary: 'undeclared' },
    { alternate: 'undeclared' },
    { state: { number: 0 } },
    { storage: [] },
    ...[
      { kind: 'column', children: [...base.view.children, ...base.view.children] },
      { kind: 'list', children: Array.from({ length: 13 }, (_, i) => ({ kind: 'field', id: String(i) })) },
      { kind: 'column', children: Array.from({ length: 100 }).fill(text) },
      { kind: 'row', children: Array.from({ length: 9 }).fill(text) },
      { kind: 'button', text: '按钮', action: 'missing' },
      { kind: 'item', text: '无值' },
      { kind: 'result', value: '无标题' },
      { kind: 'text', text: '字'.repeat(3000) },
      { kind: 'split', children: [text] },
      { kind: 'card', children: [{ kind: 'html', text: '<p>hi</p>' }] },
      Array.from({ length: 9 }).reduce((view) => ({ kind: 'card', children: [view] }), text),
    ].map((view) => ({ view })),
  ]
  for (const patch of invalid) {
    assert.throws(() => validatePanel({ ...base, ...patch }))
  }
})

test('grant is explicit, scoped to the manifest, and the CLI never performs system effects', () => {
  assert.throws(() => new Simulation(plugin, { permissions: ['system.exec'] }, run), /声明/)
  assert.throws(() => new Simulation(plugin, { query: 'a'.repeat(4097) }, run), /4096/)
  const session = new Simulation(plugin, { storage: { a: 'secret' } }, run)
  session.render()
  assert.deepEqual(session.traces[0].input.storage, {})
  for (const action of ['copy', 'open', 'read', 'get']) {
    assert.throws(() => session.step({ action }), reason('permission'))
  }
  assert.throws(() => session.step({ action: 'absent' }), reason('action'))
  assert.throws(() => session.step({ action: 'save', fields: { external: '1' } }), /未显示/)
  for (const [action, value] of [['copy', 'ok'], ['open', 'demo']]) {
    const authorized = new Simulation(plugin, { permissions }, run)
    authorized.render()
    assert.deepEqual(authorized.step({ action }), { effect: { type: action, value } })
    assert.throws(() => authorized.step({ action }), reason('action'))
  }
})

test('each step uses the latest fields, ephemeral state and callback-only preferences', () => {
  const results = scenarios(plugin, [{
    name: '模拟偏好',
    permissions: ['storage.local'],
    storage: { mode: 'old' },
    steps: [
      { action: 'save', fields: { value: 'new' }, expect: { 'state.page': 'second', 'storage.mode': 'new' } },
      { action: 'save', expect: { 'view.text': 'new' } },
    ],
  }, { name: '下个场景隔离', expect: { 'state.page': 'first' } }], (_plugin, input) => {
    const trace = { input }
    if (!input.action) {
      assert.equal(input.storage.mode, input.permissions.length ? 'old' : undefined)
      return { trace, result: base }
    }
    if (input.state.page === 'first') {
      return { trace, result: { ...base, state: { page: 'second' }, storage: { mode: input.fields.value } } }
    }
    return { trace, result: { view: { kind: 'text', text: input.storage.mode } } }
  })
  assert.deepEqual(results.map((item) => item.ok), [true, true])
  for (const access of [[], permissions]) {
    const session = new Simulation(plugin, { permissions: access }, () => ({ result: { ...base, storage: {} } }))
    assert.throws(() => session.render(), reason(access.length ? 'storage' : 'permission'))
  }
})

test('file and HTTPS callbacks require bounded fixtures and reject non-allowlisted URLs', () => {
  const session = new Simulation(plugin, { permissions }, run)
  session.render()
  for (const action of ['read', 'get']) {
    assert.throws(() => session.step({ action }), reason('data'))
    assert.throws(() => session.step({ action, data: '字'.repeat(11000) }), reason('data'))
    session.step({ action, data: '模拟正文' })
    assert.equal(session.traces.at(-1).input.data, '模拟正文')
  }
  for (const url of ['http://api.example.org', 'https://a.api.example.org', 'https://api.example.org:444', 'https://a@api.example.org', 'https://api.example.org/?a#b', 'https://api.example.org.evil.com']) {
    assert.equal(allowedURL(url, plugin.manifest.domains), false)
  }
  assert.equal(allowedURL('https://api.example.org:443/path?a=1', plugin.manifest.domains), true)
  const invalid = { ...base, actions: base.actions.map((a) => a.type === 'get' ? { ...a, value: 'https://elsewhere.com/' } : a) }
  const wrong = new Simulation(plugin, { permissions }, () => ({ result: invalid }))
  wrong.render()
  assert.throws(() => wrong.step({ action: 'get', data: 'ok' }), reason('domain'))
})

test('test assertions cannot pass on the wrong error, inherited property or missing assertion', () => {
  const results = scenarios(plugin, [
    { steps: [{ action: 'copy', expectError: 'permission' }] },
    { steps: [{ action: 'copy', expectError: 'domain' }] },
    { steps: [{ action: 'save', expectError: 'permission' }] },
    { expect: { 'view.constructor.name': 'Object' } },
    { expect: {} },
    { steps: [{ action: 'save', expect: { 'state.page': 'third' } }] },
  ], run)
  assert.deepEqual(results.map((item) => item.ok), [true, false, false, false, false, false])
  assert.match(results[5].message, /步骤 1 save.*state.page/)
})

test('island metadata is declarative and independent of the language runtime', () => {
  const meta = { id: 'test.ark', version: '1.0.0', name: 'Demo', keyword: 'test' }
  const island = { label: 'Demo', accepts: ['text', 'json'], mini: { text: 'Hi', effect: 'spark' } }
  for (const [runtime, entry] of [['javascript', 'main.js'], ['wasm', 'main.wasm']]) {
    const pkg = { ...meta, runtime, entry, island }
    assert.equal(validateManifest(pkg).island, island)
    assert.throws(() => validateManifest({ ...pkg, island: { ...island, extra: { name: 'Demo' } } }), /island 包含不支持的字段/)
    assert.throws(() => validateManifest({ ...pkg, island: { ...island, unknownAction: 'paint' } }), /island 包含不支持的字段/)
    assert.throws(() => validateManifest({ ...pkg, island: { ...island, accepts: ['rawFile'] } }))
    assert.throws(() => validateManifest({ ...pkg, island: { ...island, script: 'run' } }))
  }
})
