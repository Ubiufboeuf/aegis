import { Router, json } from 'express'
import { db } from '@/config/db'
import { HttpError } from '@/errors/HttpError'
import { success, failure } from '@/utils/response'
import { changePackages, changeSchema, packagesQuery } from './inventory'

export const packagesRouter = Router()
packagesRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

packagesRouter.get('/', async (_req, res) => {
  const { rows } = await db.execute(packagesQuery)
  success(res, { packages: rows })
})

packagesRouter.get('/:id/history', async (req, res) => {
  const { rows } = await db.execute({
    sql: 'SELECT * FROM packageMovements WHERE productId=? ORDER BY id DESC LIMIT 10',
    args: [req.params.id]
  })
  success(res, { movements: rows })
})

packagesRouter.post('/:id', json({ limit: '4kb' }), async (req, res) => {
  const parsed = changeSchema.safeParse(req.body)
  if (!parsed.success) return failure(res, 'Revisá los datos de la presentación.', { status: 400 })
  try {
    await changePackages(String(req.params.id), parsed.data)
    success(res, {})
  } catch (error) {
    if (error instanceof HttpError) return failure(res, error.message, { status: error.statusCode })
    throw error
  }
})
