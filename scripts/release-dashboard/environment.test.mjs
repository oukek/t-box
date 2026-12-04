import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createEnvironment, patchEnvironment } from './environment.mjs'

test('dotenv editing preserves untouched values/comments and multiline entries; duplicate keys are replaced once', () => {
  const source = '# keep\nMYSQL_PASSWORD="old#secret"\nCUSTOM="line1\nline2"\nPORT=6868\nPORT=9999\n'
  const updated = patchEnvironment(source, { PORT: '7000', MYSQL_PASSWORD: 'new$`secret' })
  assert.ok(updated.includes('# keep\n'))
  assert.ok(updated.includes('CUSTOM="line1\nline2"'))
  assert.equal(updated.match(/PORT=/g).length, 1)
  assert.ok(!updated.includes('old#secret'))
  assert.throws(() => patchEnvironment(source, { CUSTOM: 'all\'"`quotes' }), /引号/)
})
test('environment snapshots never return secrets; save uses revision checking and keeps unedited secrets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tbox-env-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'api'))
  writeFileSync(join(root, 'api/.env.example'), 'PORT=6868\nMYSQL_HOST=127.0.0.1:3306\nMYSQL_PASSWORD=\n')
  writeFileSync(join(root, 'api/.env'), 'PORT=6868\nMYSQL_PASSWORD=private-fixture\nEXTRA_TOKEN=token-fixture\n')
  const environment = createEnvironment(root)
  const before = environment.snapshot()
  assert.ok(!JSON.stringify(before).includes('private-fixture'))
  assert.ok(!JSON.stringify(before).includes('token-fixture'))
  environment.save({ revision: before.revision, changes: { MYSQL_HOST: 'localhost:3306' } })
  assert.equal(environment.values().MYSQL_PASSWORD, 'private-fixture')
  assert.throws(() => environment.save({ revision: before.revision, changes: { MYSQL_PASSWORD: '' } }), /其他编辑器/)
  assert.equal(environment.values().MYSQL_PASSWORD, 'private-fixture')
  const current = environment.snapshot()
  environment.save({ revision: current.revision, changes: { MYSQL_PASSWORD: '' } })
  assert.equal(environment.values().MYSQL_PASSWORD, '')
  assert.match(readFileSync(join(root, 'api/.env'), 'utf8'), /EXTRA_TOKEN=token-fixture/)
})
