import { createSale, getSale, getSales, querySales } from '@/controllers/salesController'
import { json, Router } from 'express'

export const salesRouter = Router()

salesRouter.get('/', getSales)
salesRouter.post('/', createSale)
salesRouter.get('/:id', getSale)

if ('query' in salesRouter && typeof salesRouter.query === 'function') {
  salesRouter.query('/', json({ limit: '32kb' }), querySales)
} else {
  console.warn('[Aegis] El runtime no soporta QUERY /sales')
}
