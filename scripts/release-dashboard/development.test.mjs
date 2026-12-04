import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { createDevelopment, redact } from './development.mjs'

test('logs redact raw and URL-encoded secrets and strip control sequences', () => {
  const output = redact('\x1B[31mpass with space pass%20with%20space TOKEN=hidden', { MYSQL_PASSWORD: 'pass with space' })
  assert.ok(!output.includes('pass'))
  assert.ok(!output.includes('hidden'))
  assert.ok(!output.includes('\x1B'))
})
test('owned development process streams fragmented output, rejects duplicates, stops and restarts', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tbox-dev-'))
  let revision = 'a'
  let port = '6868'
  const environment = { values: () => ({ MYSQL_PASSWORD: 'private-fixture', PORT: port }), snapshot: () => ({ exists: true }), revision: () => revision }
  const controller = createDevelopment(root, environment, { skipPorts: true, command: [process.execPath, ['-e', 'process.stdout.write(\'private-\');setTimeout(()=>console.log(\'fixture\'),20);setInterval(()=>console.log(\'tick\'),40)']] })
  t.after(async () => {
    await controller.stop()
    rmSync(root, { recursive: true, force: true })
  })
  await controller.start()
  await assert.rejects(controller.start(), /正在启动或运行/)
  const other = createDevelopment(root, environment, { skipPorts: true })
  await assert.rejects(other.start(), /已有工作台/)
  await setTimeout(160)
  assert.ok(controller.snapshot().lines.some((line) => line.text.includes('••••')))
  assert.ok(!JSON.stringify(controller.snapshot()).includes('private-fixture'))
  revision = 'b'
  port = '6869'
  assert.equal(controller.snapshot().apiOrigin, 'http://127.0.0.1:6868')
  assert.equal(controller.snapshot().needsRestart, true)
  await controller.stop()
  assert.equal(controller.snapshot().status, 'stopped')
  await controller.start()
  assert.equal(controller.snapshot().needsRestart, false)
  assert.equal(controller.snapshot().apiOrigin, 'http://127.0.0.1:6869')
  await controller.stop()
})
