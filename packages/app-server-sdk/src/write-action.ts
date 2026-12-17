/** Register alongside the matching release action. Use only the supplied transaction. */
export interface ApplicationWriteAction<Transaction> {
  appId: string
  actionId: string
  version: number
  execute(input: Record<string, unknown>, context: {
    userId: string
    transaction: Transaction
    signal: AbortSignal
  }): Promise<unknown>
}
