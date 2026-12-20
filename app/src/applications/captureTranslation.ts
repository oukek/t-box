import type { request } from '../core/network'

/** Invoked only by the Mac quick center. No screenshot, access token or model configuration crosses the bridge. */
export function captureTranslation(send: typeof request, signedIn: () => boolean) {
  const route = '/images/capture-translation'
  let pending: { id: string, controller: AbortController } | undefined
  function clear(id?: string) {
    if (id !== undefined && pending?.id !== id) {
      return
    }
    pending?.controller.abort()
    pending = undefined
  }
  async function run(id: string, body: string) {
    clear()
    if (!signedIn()) {
      return { error: 'login' }
    }
    if (!/^[\w-]{1,80}$/.test(id) || body.length > 26000) {
      return { error: 'invalid' }
    }
    const controller = new AbortController()
    pending = { id, controller }
    const common = { signal: controller.signal, canShowQuota: () => false }
    try {
      if (!body) {
        const { data } = await send<{ data: { available: boolean } }>(route, { ...common, timeoutMs: 8000 })
        return !controller.signal.aborted && signedIn() && { available: data.available === true }
      }
      const input = JSON.parse(body) as { text?: string, target?: string }
      if (typeof input?.text !== 'string' || !input.text.trim() || input.text.length > 4000 ||
        typeof input.target !== 'string' || input.target.length > 10) {
        return { error: 'invalid' }
      }
      const { data } = await send<{ data: { translation: string } }>(route, {
        ...common,
        method: 'POST',
        headers: { 'Idempotency-Key': id },
        body: JSON.stringify({ text: input.text, target: input.target }),
        timeoutMs: 115000,
      })
      return !controller.signal.aborted && signedIn() && { translation: data.translation }
    } catch (error) {
      if (controller.signal.aborted || !signedIn()) {
        return false
      }
      const { code, status } = error as { code?: string, status?: number }
      if (['QUOTA_INSUFFICIENT', 'QUOTA_TASK_LIMIT', 'BALANCE_INSUFFICIENT'].includes(code ?? '')) {
        return { error: 'quota' }
      }
      if (code === 'CAPTURE_TRANSLATION_PENDING') {
        return { error: 'pending' }
      }
      if (code === 'CAPTURE_TRANSLATION_UNCONFIRMED') {
        return { error: 'unconfirmed' }
      }
      if (code === 'CAPTURE_TRANSLATION_FAILED' || code === 'IDEMPOTENCY_CONFLICT') {
        return { error: 'failed' }
      }
      return { error: status === 401 ? 'login' : 'unavailable' }
    } finally {
      if (pending?.controller === controller) {
        pending = undefined
      }
    }
  }
  return { run, clear }
}
