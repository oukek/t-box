/** iPhone and iPad native shells share the same no-wallet-fallback rule. */
export function quotaFailureAction(nativeIos: boolean, code: unknown): 'wallet' | null {
  return ['QUOTA_INSUFFICIENT', 'BALANCE_INSUFFICIENT', 'QUOTA_TASK_LIMIT'].includes(String(code)) && !nativeIos ? 'wallet' : null
}
