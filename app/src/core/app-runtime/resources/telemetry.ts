import type { DiagnosticTrace } from '../../diagnostics/journal'
import { safeCode } from '../../diagnostics/journal'
import { request } from '../../network'
import { identity } from '../../session'

export interface LaunchMeasurement {
  id: string
  appId: string
  releaseId: string
  source: 'local' | 'network' | 'development'
  platform: string
  outcome: 'ready' | 'failed' | 'cancelled' | 'rolled_back'
  totalMs: number
  stages: Record<string, number>
  errorCode?: string
  createdAt: string
}
/** Stage boundaries measure real work; the launch animation has no influence on readiness. */
export function measureLaunch(appId: string, trace: DiagnosticTrace) {
  const start = performance.now()
  const report: LaunchMeasurement = { id: crypto.randomUUID(), appId, releaseId: '', source: 'network', platform: window.Capacitor?.getPlatform?.() || 'web', outcome: 'cancelled', totalMs: 0, stages: {}, createdAt: new Date().toISOString() }
  let previous = start
  let stage = 'resolving'
  let ended = false
  const mark = (next: string) => {
    if (ended) {
      return
    }
    const now = performance.now()
    report.stages[stage] = Math.round((report.stages[stage] || 0) + now - previous)
    previous = now
    stage = next
  }
  return {
    trace,
    report,
    mark,
    finish(outcome: LaunchMeasurement['outcome'], error?: unknown) {
      if (ended) {
        return
      }
      const lastStage = stage
      mark('finished')
      ended = true
      report.totalMs = Math.round(performance.now() - start)
      report.outcome = outcome
      if (!trace.current()) {
        return
      }
      if (error !== undefined) {
        report.errorCode = safeCode(error)
      }
      trace.record(outcome, { stage: lastStage, duration: report.totalMs, ...(error === undefined ? {} : { error }) })
      // Structured server logs are retained by PM2/container logging. Never transmit URLs, prompts or SDK data.
      if (identity.user && navigator.onLine) {
        void request(`/applications/${encodeURIComponent(appId)}/launches`, { method: 'POST', body: JSON.stringify(report), timeoutMs: 5000 }).catch(() => {})
      }
      window.dispatchEvent(new CustomEvent('tbox:application-launch', { detail: report }))
    },
  }
}
