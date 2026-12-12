import { createProduct, getProduct, getProductCodes, getProducts, queryProducts, resolveCodes } from '@/controllers/productsController'
import { json, Router } from 'express'

export const productsRouter = Router()

productsRouter.get('/', getProducts)
productsRouter.post('/', createProduct)
productsRouter.get('/:id', getProduct)
productsRouter.get('/:id/codes', getProductCodes)
productsRouter.post('/resolve-codes', resolveCodes)

if ('query' in productsRouter && typeof productsRouter.query === 'function') {
  productsRouter.query('/', json({ limit: '32kb' }), queryProducts)
} else {
  console.warn('[Aegis] El runtime no soporta QUERY /products')
}
