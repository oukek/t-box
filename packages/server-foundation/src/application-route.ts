/** Transport-neutral route declaration supplied by trusted application server code. */
export interface ApplicationRoute {
  path: string
  access: 'public' | 'account'
  bodyLimit: number
  rateLimit?: { max: number, timeWindow: string }
  execute(body: unknown, context: { subject: string }): Promise<{ data: unknown } | { status: number, error: { message: string } }>
}
