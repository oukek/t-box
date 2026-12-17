import type { AppRelease, MarketEntry } from '@t-box/app-contracts'
import type { ApiError } from '@t-box/server-foundation/errors'
import type { DataSource } from 'typeorm'
import assert from 'node:assert/strict'
import test from 'node:test'
import { CALL_APPLICATION_ACTIONS_PERMISSION } from '@t-box/app-contracts'
import { calculatorBackend, calculatorRelease } from '@t-box/calculator-server'
import Fastify from 'fastify'
import { registerCrossApplicationActions } from '../src/application-platform/cross-application-actions.js'
import { ApplicationPlatform } from '../src/application-platform/service.js'
import { ErrorCode } from '../src/error-codes.js'

function installed(release: AppRelease): MarketEntry {
  return { release, installation: { appId: release.appId, releaseId: release.releaseId, generation: 2, status: 'active', operationId: null, targetReleaseId: null, grants: [...release.permissions] } }
}

test('application action gateway enforces both installations and requires explicit registration for writes', async () => {
  const caller = installed({ ...calculatorRelease, appId: 'source', releaseId: 'source-1', permissions: [CALL_APPLICATION_ACTIONS_PERMISSION] })
  const target = installed(calculatorRelease)
  const write = { ...calculatorBackend.actions![0]!, id: 'write', effect: 'write' as const }
  target.release = { ...target.release, permissions: [...target.release.permissions, 'calculator.write'] }
  target.installation!.grants.push('calculator.write')
  const service = new ApplicationPlatform({} as DataSource, [])
  const entries = [caller, target]
  service.catalog = async (user) => user === 'owner' ? entries : []
  service.assertActive = async (user, appId, expected) => {
    const entry = (await service.catalog(user)).find(({ release }) => release.appId === appId)
    if (!entry?.installation || entry.installation.status !== 'active') {
      throw ErrorCode.APP_NOT_INSTALLED()
    }
    if (expected && (entry.installation.releaseId !== expected.releaseId || entry.installation.generation !== expected.generation)) {
      throw ErrorCode.APP_RUNTIME_EXPIRED()
    }
    return { release: entry.release, installation: entry.installation }
  }
  let invocations = 0
  service.bind('calculator', {
    ...calculatorBackend,
    actions: [...calculatorBackend.actions!, write],
    invoke(input, signal) {
      invocations++
      assert.equal(input.subject, service.subject('owner', 'calculator'))
      return calculatorBackend.invoke(input, signal)
    },
  })
  const app = Fastify()
  app.setErrorHandler((error: ApiError, _request, reply) => reply.code(error.statusCode ?? 500).send({ error: { code: error.code, message: error.message } }))
  registerCrossApplicationActions(app, service, async (authorization) => {
    if (!authorization?.startsWith('Bearer ')) {
      throw ErrorCode.UNAUTHENTICATED()
    }
    const id = authorization.slice(7)
    return { user: { id, nickname: id, username: id, createdAt: '2026-01-01T00:00:00Z' }, sessionHash: id }
  })
  const path = '/api/v1/app-actions/source'
  const headers = { 'authorization': 'Bearer owner', 'idempotency-key': 'cross-action-test' }
  const payload = { appId: 'calculator', releaseId: target.release.releaseId, generation: 2, actionId: 'calculate', version: 1, sourceReleaseId: 'source-1', sourceGeneration: 2, arguments: { kind: 'basic', values: { expression: '(7+5)*3', angle: 'deg', ans: '0' } } }
  const discover = () => app.inject({ url: `${path}?releaseId=source-1&generation=2`, headers })
  const invoke = (changes: Partial<typeof payload> & { sourceSubject?: string } = {}, token = 'Bearer owner') => app.inject({ method: 'POST', url: path, headers: { ...headers, authorization: token }, payload: { ...payload, ...changes } })
  try {
    const found = await discover()
    assert.equal(found.statusCode, 200, found.body)
    assert.deepEqual(found.json().data.map(({ id }: { id: string }) => id), ['calculate'])
    const result = await invoke()
    assert.equal(result.statusCode, 200, result.body)
    assert.deepEqual(result.json().data, await calculatorBackend.invoke({ appId: 'calculator', releaseId: target.release.releaseId, generation: 2, invocationId: 'comparison', subject: 'comparison', method: 'calculate', arguments: payload.arguments }))
    assert.equal((await invoke({ actionId: 'write' })).statusCode, 403)
    assert.equal((await invoke({ version: 99 })).statusCode, 403)
    assert.equal((await invoke({ generation: 3 })).statusCode, 403)
    assert.equal((await invoke({ sourceGeneration: 3 })).statusCode, 409)
    assert.ok((await invoke({}, 'Bearer other')).statusCode >= 400)
    let writes = 0
    service.writes.register({ appId: 'calculator', actionId: 'write', version: 1, async execute() {
      return null
    } })
    service.writes.execute = async (userId, source, action, args, key, signal) => {
      assert.equal(userId, 'owner')
      assert.equal(source.appId, 'source')
      assert.equal(action.id, 'write')
      assert.deepEqual(args, payload.arguments)
      assert.equal(key, headers['idempotency-key'])
      assert.equal(signal.aborted, false)
      writes++
      return { saved: true }
    }
    const writePayload = { ...payload, actionId: 'write', sourceSubject: service.subject('owner', 'source') }
    assert.equal((await discover()).json().data.find((item: { id: string }) => item.id === 'write').effect, 'write')
    assert.equal((await invoke({ actionId: 'write' })).statusCode, 403)
    assert.equal((await invoke({ ...writePayload, sourceSubject: service.subject('other', 'source') })).statusCode, 403)
    assert.deepEqual((await invoke(writePayload)).json().data, { saved: true })
    target.installation!.grants = ['storage']
    assert.deepEqual((await discover()).json().data, [])
    assert.equal((await invoke()).statusCode, 403)
    assert.equal((await invoke(writePayload)).statusCode, 403)
    target.installation!.grants = [...target.release.permissions]
    caller.installation!.grants = []
    assert.equal((await invoke(writePayload)).statusCode, 403)
    assert.equal(writes, 1)
    assert.equal((await discover()).statusCode, 403)
    assert.equal(invocations, 1)
  } finally {
    await app.close()
  }
})
