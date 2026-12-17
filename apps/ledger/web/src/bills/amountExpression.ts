import { ErrorCode } from '../error-codes.js'

interface Fraction { numerator: bigint, denominator: bigint }

export type AmountCalculation = { amount: string, error: '' } | { amount: null, error: string }

/** Small arithmetic grammar; decimal operands stay exact until final rounding to cents. */
export function calculateAmount(expression: string): AmountCalculation {
  if (!expression.trim()) {
    return { amount: null, error: '请输入金额或算式' }
  }
  if (expression.length > 200) {
    return { amount: null, error: '算式最多 200 个字符' }
  }
  const source = expression.normalize('NFKC').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
  let index = 0
  function fail(message = '算式未完成或格式不正确'): never {
    throw ErrorCode.INTERNAL_INVALID_AMOUNT(message)
  }
  function space() {
    while (/\s/.test(source[index] || '') && index < source.length) {
      index++
    }
  }
  function take(operator: string) {
    space()
    if (source[index] !== operator) {
      return false
    }
    index++
    return true
  }
  function fraction(numerator: bigint, denominator: bigint): Fraction {
    if (denominator === 0n) {
      fail('不能除以零')
    }
    if (denominator < 0n) {
      numerator = -numerator
      denominator = -denominator
    }
    let a = numerator < 0n ? -numerator : numerator
    let b = denominator
    while (b) {
      const remainder = a % b
      a = b
      b = remainder
    }
    return { numerator: numerator / a, denominator: denominator / a }
  }
  function primary(): Fraction {
    if (take('+')) {
      return primary()
    }
    if (take('-')) {
      const value = primary()
      return { ...value, numerator: -value.numerator }
    }
    if (take('(')) {
      const value = sum()
      if (!take(')')) {
        fail()
      }
      return value
    }
    space()
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(index))?.[0]
    if (!number) {
      fail()
    }
    index += number.length
    const [whole, decimal = ''] = number.split('.')
    return fraction(BigInt((whole || '0') + decimal), 10n ** BigInt(decimal.length))
  }
  function product(): Fraction {
    let value = primary()
    for (;;) {
      if (take('*')) {
        const right = primary()
        value = fraction(value.numerator * right.numerator, value.denominator * right.denominator)
      } else if (take('/')) {
        const right = primary()
        value = fraction(value.numerator * right.denominator, value.denominator * right.numerator)
      } else {
        return value
      }
    }
  }
  function sum(): Fraction {
    let value = product()
    for (;;) {
      const sign = take('+') ? 1n : take('-') ? -1n : 0n
      if (!sign) {
        return value
      }
      const right = product()
      value = fraction(value.numerator * right.denominator + sign * right.numerator * value.denominator, value.denominator * right.denominator)
    }
  }
  try {
    const value = sum()
    space()
    if (index !== source.length) {
      fail()
    }
    if (value.numerator <= 0n) {
      fail('计算结果必须大于 0')
    }
    const cents = (value.numerator * 200n + value.denominator) / (value.denominator * 2n)
    if (cents === 0n) {
      fail('计算结果四舍五入后须至少为 0.01 元')
    }
    if (value.numerator * 100n > 99999999999n * value.denominator || cents > 99999999999n) {
      fail('金额不能超过 999,999,999.99 元')
    }
    return { amount: `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`, error: '' }
  } catch (cause) {
    return { amount: null, error: cause instanceof Error ? cause.message : '算式格式不正确' }
  }
}

/** Accept unfinished arithmetic while typing, but never strip words from a pasted amount. */
export function isAmountExpression(value: string) {
  return /^[\d.()+\-*/×÷−\s]*$/.test(value.normalize('NFKC'))
}
