import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quotaFailureAction } from '../src/features/billing/quota-policy'

test('native iPhone/iPad quota failures never route to wallet while web and Mac open wallet', () => {
  for (const code of ['QUOTA_INSUFFICIENT', 'BALANCE_INSUFFICIENT', 'QUOTA_TASK_LIMIT']) {
    assert.equal(quotaFailureAction(true, code), null)
    assert.equal(quotaFailureAction(false, code), 'wallet')
  }
  for (const code of ['AI_NOT_CONFIGURED', 'QUOTA_TARIFF_REQUIRED', 'FORBIDDEN', 'RECOGNITION_PENDING', null]) {
    assert.equal(quotaFailureAction(true, code), null)
    assert.equal(quotaFailureAction(false, code), null)
  }
})
