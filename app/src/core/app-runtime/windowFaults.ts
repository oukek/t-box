// Own this counter in the window, not in a disposable channel. An application
// that reaches ready and immediately crashes must still exhaust the budget.
export function windowFaults(now = () => performance.now()) {
  const failures: number[] = []
  return {
    allowRestart() {
      const time = now()
      while (failures.length && time - failures[0]! >= 60000) {
        failures.shift()
      }
      if (failures.length >= 2) {
        return false
      }
      failures.push(time)
      return true
    },
    reset() {
      failures.length = 0
    },
  }
}
