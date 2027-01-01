import type { AppDependencies } from '../app.js'
import Fastify from 'fastify'
import { registerExecution } from './execution.js'

export function createWorkerApp(deps: AppDependencies) {
  const app = Fastify({ logger: deps.logger ?? false })
  registerExecution(app, { ...deps, taskWorker: true })
  return app
}
