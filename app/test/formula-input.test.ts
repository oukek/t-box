import assert from 'node:assert/strict'
import { test } from 'node:test'
import { editFormula, vFormulaInput } from '@t-box/ui-kit/formulaInput'
import { evaluateExpression } from '../../apps/calculator/contracts/src/expression'
import { calculateAmount } from '../../apps/ledger/web/src/bills/amountExpression'

const edit = (value: string, start: number, key: string, end = start, answer?: string) => editFormula({ value, start, end }, key, answer)

test('formula editing pairs Western and Chinese parentheses, wraps a selection and skips existing closers', () => {
  assert.deepEqual(edit('2*', 2, '（'), { value: '2*（）', start: 3, end: 3 })
  assert.deepEqual(edit('2*（）', 3, '('), { value: '2*（()）', start: 4, end: 4 })
  assert.deepEqual(edit('2*（()）', 4, 'backspace'), { value: '2*（）', start: 3, end: 3 })
  assert.deepEqual(edit('2*（7）', 4, ')'), { value: '2*（7）', start: 5, end: 5 })
  assert.deepEqual(edit('2*7+1', 2, 'sqrt(', 5), { value: '2*sqrt(7+1)', start: 7, end: 10 })
  assert.deepEqual(edit('2*7+1', 2, '（）', 5), { value: '2*（7+1）', start: 3, end: 6 })
  assert.deepEqual(edit('12+34', 3, 'backspace'), { value: '1234', start: 2, end: 2 })
  assert.deepEqual(edit('12+34', 0, 'backspace', 2), { value: '+34', start: 0, end: 0 })
  assert.equal(evaluateExpression('（2+sqrt(9）)*2'), 10)
  assert.equal(evaluateExpression('max（2，4）'), 4)
  assert.equal(calculateAmount('（18.5+6.5)*2').amount, '50.00')
})

test('a confirmed answer continues with an operator and a digit starts a new expression', () => {
  assert.equal(edit('5-7', 3, '^', 3, '-2').value, '(-2)^')
  assert.equal(edit('5+2', 3, '*', 3, '7').value, '7*')
  assert.equal(edit('5+2', 3, '3', 3, '7').value, '3')
  assert.equal(edit('5+2', 0, '4', 1, '7').value, '4+2')
})

test('typing the same digit after a completed result leaves completed mode even if text did not change', () => {
  const field = Object.assign(new EventTarget(), {
    value: '2',
    selectionStart: 1,
    selectionEnd: 1,
    maxLength: 2000,
    setSelectionRange(start: number, end: number) {
      this.selectionStart = start
      this.selectionEnd = end
    },
  })
  let confirmed: string | undefined = '2'
  field.addEventListener('input', () => {
    confirmed = undefined
  })
  const options = { completed: () => confirmed }
  const mount = vFormulaInput.mounted as unknown as (el: typeof field, binding: { value: typeof options }) => void
  mount(field, { value: options })
  const type = (data: string) => {
    const event = Object.assign(new Event('beforeinput', { cancelable: true }), { data, inputType: 'insertText' })
    if (field.dispatchEvent(event)) {
      field.value += data
    }
  }
  type('2')
  type('3')
  assert.equal(field.value, '23')
})
