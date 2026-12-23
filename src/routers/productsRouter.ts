import { packagesRouter } from '@/packages/router'
import { createProduct, getProduct, getProductCodes, getProductImage, getProductImages, getProducts, getProductThumbnail, queryProducts, resolveCodes, updateProduct } from '@/controllers/productsController'
import { json, Router } from 'express'

export const productsRouter = Router()
productsRouter.use('/packages', packagesRouter)

productsRouter.get('/', getProducts)
productsRouter.post('/', createProduct)
productsRouter.get('/:id', getProduct)
productsRouter.put('/:id', json({ limit: '256kb' }), updateProduct)
productsRouter.patch('/:id', json({ limit: '256kb' }), updateProduct)
productsRouter.get('/:id/codes', getProductCodes)
productsRouter.post('/resolve-codes', resolveCodes)
productsRouter.get('/:id/images', getProductImages)
productsRouter.get('/:id/images/:imageId', getProductImage)
productsRouter.get('/:id/images/:imageId/thumbnail', getProductThumbnail)

if ('query' in productsRouter && typeof productsRouter.query === 'function') {
  productsRouter.query('/', json({ limit: '32kb' }), queryProducts)
} else {
  console.warn('[Aegis] El runtime no soporta QUERY /products')
}
