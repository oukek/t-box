import type { HostMethod } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SdkErrorCode } from '@t-box/app-sdk'
import { createDiagnosticJournal, safeCode } from '../src/core/diagnostics/journal'

test('same-app instances, rollback, retry and delayed callbacks keep their own attempt', () => {
  const journal = createDiagnosticJournal()
  const a = journal.open('calendar')
  const first = a.start()
  first.record('rollback', { stage: 'connecting' })
  first.record('rolled_back')
  const second = a.start()
  const b = journal.open('calendar').start()
  second.record('ready', { duration: 27 })
  b.record('failed', { stage: 'loading' })
  first.record('sdk', { method: 'device.invoke', error: SdkErrorCode.DEVICE_PERMISSION_DENIED() })
  assert.deepEqual(journal.rows.value.map((r) => [r.instance, r.attempt, r.kind]), [
    [1, 1, 'denied'],
    [2, 1, 'failed'],
    [1, 2, 'ready'],
    [2, 1, 'launch'],
    [1, 2, 'retry'],
    [1, 1, 'rolled_back'],
    [1, 1, 'rollback'],
    [1, 1, 'launch'],
  ])
})

test('only fixed method names, stages and error codes can enter an export', () => {
  const journal = createDiagnosticJournal()
  const trace = journal.open('time').start()
  const error = { code: 'CANARY_TOKEN', message: 'CANARY_FILE', body: 'CANARY_TEXT', stack: 'CANARY_STACK' }
  trace.record('sdk', { method: 'files.read?CANARY' as HostMethod, stage: 'CANARY_URL', error })
  trace.record('sdk', { method: 'storage.get', error: SdkErrorCode.INVALID_ARGUMENTS('CANARY_SECRET') })
  journal.open('https://CANARY').start()
  const data = JSON.stringify(journal.rows.value)
  assert.doesNotMatch(data, /CANARY/)
  assert.match(data, /storage.get/)
  assert.match(data, /INVALID_ARGUMENTS/)
  assert.match(data, /UNKNOWN/)
  assert.equal(safeCode({ get code() {
    throw error
  } }), 'UNKNOWN')
})

test('bounded session rejects stale work even when returning to the first account', () => {
  const journal = createDiagnosticJournal()
  const instance = journal.open('time')
  const old = instance.start()
  const repair = journal.open('time', true).capture()
  for (let index = 0; index < 250; index++) {
    old.record('sdk', { error: new Error('fixture') })
  }
  assert.equal(journal.rows.value.length, 200)
  assert.equal(journal.rows.value[0]?.sequence, 251)
  journal.reset()
  assert.equal(old.current(), false)
  journal.open('calendar').start()
  journal.reset()
  repair.record('repaired')
  old.record('ready')
  instance.start().record('failed')
  assert.deepEqual(journal.rows.value, [])
  journal.open('time').start()
  assert.equal(journal.rows.value[0]?.sequence, 1)
})
