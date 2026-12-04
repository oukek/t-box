import type { CreativeServices } from '@t-box/server-foundation/creative-services'
import type { CreativeInput } from '@t-box/shop-tools-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCreativeModel } from '../server/src/creative-model.js'

const input: CreativeInput = { title: '真实商品', description: '原始规格', imageId: '', fields: ['title'], rules: { title: '简洁', description: '', image: '', language: '中文' } }
function services(overrides: Partial<CreativeServices>): CreativeServices {
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected capability')
  }
  return { text: unexpected, original: unexpected, readAuthorized: unexpected, download: unexpected, normalize: unexpected, upload: unexpected, image: unexpected, invalid: (message) => new Error(message), failure: (error) => error as Error, imageRequired: () => new Error('image required'), ...overrides }
}
test('app-owned creative prompts preserve source data and validate requested output fields', async () => {
  const original = structuredClone(input)
  const model = createCreativeModel(services({ text: async (request) => {
    assert.equal(request.supportsVision, false)
    assert.match(request.instructions, /不虚构卖点、认证或规格/)
    assert.deepEqual(JSON.parse((request.content[0] as { text: string }).text), { sourceTitle: input.title, sourceDescription: input.description, language: '中文', fields: ['title'], requirements: { title: '简洁' } })
    return '```json\n{"title":" 优化标题 "}\n```'
  } }))
  assert.deepEqual(await model.text(input, new AbortController().signal), { title: '优化标题' })
  assert.deepEqual(input, original)
  await assert.rejects(createCreativeModel(services({ text: async () => '{"description":"错误字段"}' })).text(input, new AbortController().signal), /完整的标题或描述/)
})
test('image creative validates the authorized original before invoking generation', async () => {
  const events: string[] = []
  const model = createCreativeModel(services({ original: async (id) => {
    events.push(`read:${id}`)
    return { file: { mimeType: 'image/png' }, base64: '' }
  }, image: async (prompt, ids) => {
    events.push('generate')
    assert.deepEqual(ids, ['original'])
    assert.match(prompt, /保持商品外观、数量和规格真实准确/)
    return 'generated'
  } }))
  assert.equal(await model.image({ ...input, imageId: 'original' }, new AbortController().signal), 'generated')
  assert.deepEqual(events, ['read:original', 'generate'])
  const denied = createCreativeModel(services({ original: async () => {
    throw new Error('forbidden')
  } }))
  await assert.rejects(denied.image({ ...input, imageId: 'foreign' }, new AbortController().signal), /forbidden/)
})
