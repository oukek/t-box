import type { BillInput } from '@t-box/ledger-contracts'
import type { FastifyInstance } from 'fastify'
import type { CategoryRepository } from './categories/repository.js'
import type { BillRepository } from './repository.js'
import { parseCategoryInput } from './categories/validation.js'
import { notFound } from './errors.js'
import { parseBillInput, parseId, parseListFilters, parseSummaryQuery } from './validation.js'

export function registerStandaloneLedger(app: FastifyInstance, deps: { bills: BillRepository, categories?: CategoryRepository }, unavailable: () => Error) {
  const categories = () => {
    if (!deps.categories) {
      throw unavailable()
    }
    return deps.categories
  }
  app.get('/api/v1/categories', async () => ({
    data: await categories().list(),
  }))
  app.post('/api/v1/categories', async (request, reply) => {
    const category = await categories().create(
      parseCategoryInput(request.body),
    )
    return reply
      .code(201)
      .header('Location', `/api/v1/categories/${category.id}`)
      .send({ data: category })
  })
  app.get('/api/v1/bills', async (request) => {
    const filters = parseListFilters(request.query)
    const result = await deps.bills.list(filters)
    return {
      data: result.data,
      meta: {
        page: filters.page,
        pageSize: filters.pageSize,
        total: result.total,
      },
    }
  })
  app.get('/api/v1/bills/summary', async (request) => {
    return {
      data: await deps.bills.summary(parseSummaryQuery(request.query)),
    }
  })
  app.get<{ Params: { id: string } }>(
    '/api/v1/bills/:id',
    async (request) => {
      const bill = await deps.bills.get(parseId(request.params.id))
      if (!bill) {
        notFound()
      }
      return { data: bill }
    },
  )

  app.post('/api/v1/bills', async (request, reply) => {
    const input = parseBillInput(request.body) as BillInput
    await categories().validate(input)
    const bill = await deps.bills.create(input)
    return reply
      .code(201)
      .header('Location', `/api/v1/bills/${bill.id}`)
      .send({ data: bill })
  })
  app.patch<{ Params: { id: string } }>(
    '/api/v1/bills/:id',
    async (request) => {
      const id = parseId(request.params.id)
      const patch = parseBillInput(request.body, true)
      const current = await deps.bills.get(id)
      if (!current) {
        notFound()
      }
      const merged = { ...current, ...patch }
      await categories().validate(merged)
      // Write this coupled pair together, so concurrent partial updates cannot
      // produce an invalid type/category combination between validation and SQL.
      const changes =
        patch.type || patch.category
          ? { ...patch, type: merged.type, category: merged.category }
          : patch
      const bill = await deps.bills.update(id, changes)
      if (!bill) {
        notFound()
      }
      return { data: bill }
    },
  )

  app.delete<{ Params: { id: string } }>(
    '/api/v1/bills/:id',
    async (request, reply) => {
      const removed = await deps.bills.delete(parseId(request.params.id))
      if (!removed) {
        notFound()
      }
      return reply.code(204).send()
    },
  )
}
