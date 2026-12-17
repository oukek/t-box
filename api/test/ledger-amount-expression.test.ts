import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateAmount } from '@t-box/ledger-web/bills/amountExpression'

test('amount formulas respect precedence and decimal precision, rounding only the final amount', () => {
  for (const [expression, amount] of [
    ['12.30', '12.30'],
    ['18.5+6.5*2', '31.50'],
    ['(18.5+6.5)*2', '50.00'],
    ['0.1+0.2', '0.30'],
    ['1/3*3', '1.00'],
    ['1.005', '1.01'],
    ['1/8', '0.13'],
    ['1-(-2)', '3.00'],
    ['.5+.5', '1.00'],
    ['（１２＋３）×２÷５', '6.00'],
    ['999999999.99', '999999999.99'],
  ] as const) {
    assert.deepEqual(calculateAmount(expression), { amount, error: '' }, expression)
  }
})

test('invalid or unsafe formulas never produce a submitted monetary value', () => {
  for (const expression of ['', '1+', '(2+3', '1/0', '0/0', '0', '-1', '0.004', '1000000000', '999999999.991', '1e3', '2(3)', '1 2', 'Math.random()', 'alert(1)', '1;2', '1+2'.repeat(100)]) {
    const result = calculateAmount(expression)
    assert.equal(result.amount, null, expression)
    assert.ok(result.error, expression)
  }
})
