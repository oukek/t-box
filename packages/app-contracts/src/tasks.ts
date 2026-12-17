export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/** Only the originating application can retrieve its task outputs. */
export interface ApplicationTask<T = unknown> {
  id: string
  kind: 'upload' | 'download' | 'processing'
  title: string
  status: TaskStatus
  stage: string
  progress?: number
  error?: string
  result?: T
}
