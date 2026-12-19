import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readJSON } from './io.mjs'
import { ensure, object } from './manifest.mjs'
import { Simulation } from './preview.mjs'

function assertStep(item, run) {
  ensure(object(item), '测试步骤必须为对象')
  if (Object.hasOwn(item, 'expectError')) {
    ensure(typeof item.expectError === 'string' && !!item.expectError && !Object.hasOwn(item, 'expect'), 'expectError 需单独指定错误码')
    try {
      run()
    } catch (error) {
      ensure(error.code === item.expectError, '预期 ' + item.expectError + '，实际 ' + (error.code ?? '') + ' ' + error.message)
      return
    }
    throw new Error('预期 ' + item.expectError + '，实际操作成功')
  }
  const actual = run()
  ensure(object(item.expect) && Object.keys(item.expect).length, '请用 expect 指定至少一条断言')
  for (const [path, expected] of Object.entries(item.expect)) {
    const entry = path.split('.').reduce((value, key) => value != null && Object.hasOwn(value, key) ? value[key] : undefined, actual)
    ensure(isDeepStrictEqual(entry, expected), path + ' 预期 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(entry))
  }
}

export function scenarios(plugin, cases, invoke) {
  ensure(Array.isArray(cases) && cases.length > 0, 'ark-tests.json 需要非空数组')
  return cases.map((item, index) => {
    const name = item?.name || '场景 ' + (index + 1)
    let step = '首次渲染'
    let session
    try {
      session = new Simulation(plugin, item, invoke)
      ensure(item.steps === undefined || Array.isArray(item.steps), 'steps 应为数组')
      if (item.expect !== undefined || item.expectError !== undefined || !item.steps?.length) {
        assertStep(item, () => session.render())
      } else {
        session.render()
      }
      for (const [i, entry] of (item.steps ?? []).entries()) {
        step = '步骤 ' + (i + 1) + ' ' + (entry?.action ?? '')
        ensure(typeof entry?.action === 'string' && !!entry.action, '缺少 action')
        assertStep(entry, () => session.step(entry))
      }
      return { name, ok: true }
    } catch (error) {
      return { name, ok: false, message: step + ' · ' + error.message, trace: session?.traces.at(-1) }
    }
  })
}

export function testProject(folder, plugin) {
  return scenarios(plugin, readJSON(join(folder, 'ark-tests.json'), 1024 * 1024))
}
