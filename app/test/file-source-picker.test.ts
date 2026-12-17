import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { parse, compileScript } = require('vue/compiler-sfc')

const dom = new JSDOM('<body><main></main></body>')
const keys = ['window', 'document', 'HTMLElement', 'SVGElement', 'Element', 'Node'] as const
const before = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
for (const key of keys) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false
  this.dispatchEvent(new dom.window.Event('close'))
}
const vueUrl = pathToFileURL(require.resolve('vue')).href
const { createApp, h, nextTick } = await import(vueUrl)
const modules = new Map<string, string>()
function sourceUrl(filename: string): string {
  if (modules.has(filename)) {
    return modules.get(filename)!
  }
  const raw = readFileSync(filename, 'utf8')
  const content = filename.endsWith('.vue') ? compileScript(parse(raw, { filename }).descriptor, { id: filename, inlineTemplate: true }).content : raw
  let code = ts.transpileModule(content, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText
  code = code.replace(/from (['"])([^'"]+)\1/g, (original, _quote, name) => {
    if (name === 'vue') {
      return `from '${vueUrl}'`
    }
    if (name.startsWith('.')) {
      return `from '${sourceUrl(resolve(dirname(filename), name.endsWith('.vue') || name.endsWith('.ts') ? name : name + '.ts'))}'`
    }
    return original
  })
  const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  modules.set(filename, url)
  return url
}
const { default: FileTrigger } = await import(sourceUrl(fileURLToPath(new URL('../../packages/ui-kit/src/FileTrigger.vue', import.meta.url))))
after(() => {
  dom.window.close()
  for (const key of keys) {
    const descriptor = before.get(key)
    if (descriptor) {
      Object.defineProperty(globalThis, key, descriptor)
    } else {
      Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('single camera source goes directly to the existing picker; multiple sources select once and cancel does not invoke it', async () => {
  const calls: unknown[] = []
  async function select(options: unknown) {
    calls.push(options)
    return []
  }
  let app = createApp({ render: () => h(FileTrigger, { select, sources: ['camera'], class: 'named-trigger' }, () => '拍照') })
  app.mount(document.querySelector('main')!)
  document.querySelector<HTMLButtonElement>('.named-trigger')!.click()
  await nextTick()
  assert.equal(calls.length, 1)
  assert.deepEqual((calls[0] as { sources: string[] }).sources, ['camera'])
  assert.equal(document.querySelector('dialog[open]'), null)
  app.unmount()
  calls.length = 0
  app = createApp({ render: () => h(FileTrigger, { select, sources: ['camera', 'photos', 'files'], class: 'named-trigger' }, () => '选择图片') })
  app.mount(document.querySelector('main')!)
  try {
    document.querySelector<HTMLButtonElement>('.named-trigger')!.click()
    await nextTick()
    assert.equal(calls.length, 0)
    assert.ok(document.querySelector('dialog.sheet-bottom[open]'))
    const options = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] .file-source-option')]
    assert.equal(options.length, 3)
    options[0]!.click()
    await nextTick()
    await nextTick()
    assert.equal(calls.length, 1)
    assert.deepEqual((calls[0] as { sources: string[] }).sources, ['camera'])
    assert.equal(document.querySelector('dialog[open]'), null)
    document.querySelector<HTMLButtonElement>('.named-trigger')!.click()
    await nextTick()
    document.querySelector<HTMLButtonElement>('.file-source-cancel')!.click()
    await nextTick()
    assert.equal(calls.length, 1)
    assert.equal(document.querySelector('dialog[open]'), null)
  } finally {
    app.unmount()
  }
})

test('source discovery removes unavailable actions and never substitutes a required camera', async () => {
  const calls: unknown[] = []
  const errors: string[] = []
  const fixture = (sources: string[]) => createApp({
    render: () => h(FileTrigger, {
      sources,
      availableSources: async () => ['files'],
      select: async (options: unknown) => {
        calls.push(options)
        return []
      },
      onError: (error: string) => errors.push(error),
      class: 'named-trigger',
    }, () => '添加附件'),
  })
  for (const sources of [['camera', 'photos', 'files'], ['camera']]) {
    const app = fixture(sources)
    app.mount(document.querySelector('main')!)
    try {
      document.querySelector<HTMLButtonElement>('.named-trigger')!.click()
      await nextTick()
      await nextTick()
      assert.equal(document.querySelector('dialog[open]'), null)
    } finally {
      app.unmount()
    }
  }
  assert.equal(calls.length, 1)
  assert.deepEqual((calls[0] as { sources: string[] }).sources, ['files'])
  assert.deepEqual(errors, ['当前设备没有可用的选择来源'])
})

test('an SDK desktop picker skips the source sheet synchronously without widening image-only selection', async () => {
  const calls: unknown[] = []
  const select = Object.assign(async (options: unknown) => {
    calls.push(options)
    return []
  }, { pickerSources: () => ['files'] })
  for (const accept of [undefined, 'image/jpeg,.png']) {
    const app = createApp({ render: () => h(FileTrigger, { select, accept, multiple: true, sources: ['camera', 'photos'], class: 'named-trigger' }, () => '图片识别') })
    app.mount(document.querySelector('main')!)
    try {
      document.querySelector<HTMLButtonElement>('.named-trigger')!.click()
      assert.deepEqual(calls.pop(), { accept: accept ?? 'image/*', sources: ['files'], multiple: true })
      await nextTick()
      assert.equal(document.querySelector('dialog[open]'), null)
    } finally {
      app.unmount()
    }
  }
})
