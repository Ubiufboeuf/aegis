import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { db, connectToDB } from '@/config/db'
import { updateProductService } from '@/services/productUpdateService'
import type { CreateProduct } from '@/types/productsTypes'

let product: CreateProduct
let codeIds: string[]
let imageIds: string[]

beforeAll(async () => {
  if (process.env.DB !== 'local') throw new Error('Estas pruebas requieren una BD local')
  await connectToDB()
})

beforeEach(async () => {
  product = {
    id: crypto.randomUUID(), title: 'Edición de prueba', subtitle: '', brand: '', provider: '', category: '',
    costPrice: 100, costCurrency: 'USD', salePrice: 200, saleCurrency: 'USD', stock: 6,
    codes: [{ code: 'A', type: 'MAIN', isMain: true }, { code: 'B', type: 'BARCODE_INTERNAL', isMain: false }]
  }
  codeIds = [crypto.randomUUID(), crypto.randomUUID()]
  imageIds = [crypto.randomUUID(), crypto.randomUUID()]
  await db.batch([
    { sql: "INSERT INTO products(id,title,costPrice,costCurrency,salePrice,saleCurrency,stock,requestHash) VALUES (?,?,?,?,?,?,?, 'original')",
      args: [product.id, product.title, product.costPrice, product.costCurrency, product.salePrice, product.saleCurrency, product.stock] },
    ...product.codes.map((code, i) => ({
      sql: 'INSERT INTO productCodes(id,productId,code,type,isMain) VALUES (?,?,?,?,?)',
      args: [codeIds[i]!, product.id, code.code, code.type, Number(code.isMain)]
    })),
    ...imageIds.map((imageId, index) => ({
      sql: "INSERT INTO productImages(id,productId,objectKey,contentType,byteSize,sha256,position) VALUES (?,?,?,'image/webp',1,?,?)",
      args: [imageId, product.id, 'test/' + imageId, 'a'.repeat(64), index]
    }))
  ], 'write')
})

afterEach(async () => {
  await db.batch([
    { sql: 'DELETE FROM stockMovements WHERE productId=?', args: [product.id] },
    { sql: 'DELETE FROM productEvents WHERE productId=?', args: [product.id] },
    { sql: 'DELETE FROM productImages WHERE productId=?', args: [product.id] },
    { sql: 'DELETE FROM productCodes WHERE productId=?', args: [product.id] },
    { sql: 'DELETE FROM products WHERE id=?', args: [product.id] }
  ], 'write')
})
afterAll(() => db?.close())

async function rows (table: string) {
  return (await db.execute({ sql: 'SELECT * FROM ' + table + ' WHERE ' + (table === 'products' ? 'id' : 'productId') + ' = ?', args: [product.id] })).rows
}

test('edita datos, registra el ajuste negativo y conserva los identificadores', async () => {
  const after = { ...product, title: 'Nuevo título', salePrice: 12345, stock: -2.5 }
  await updateProductService(product.id, { before: product, after })
  const [row] = await rows('products')
  expect(row).toMatchObject({ title: after.title, salePrice: 12345, stock: -2.5, requestHash: 'original' })
  expect(await rows('stockMovements')).toHaveLength(1)
  expect((await rows('stockMovements'))[0]).toMatchObject({ quantityDelta: -8.5, stockBefore: 6, stockAfter: -2.5 })
  expect(await rows('productEvents')).toHaveLength(3)
  expect(await rows('productImages')).toHaveLength(2)
  await updateProductService(product.id, { before: product, after })
  expect(await rows('stockMovements')).toHaveLength(1)
  expect(await rows('productEvents')).toHaveLength(3)
})

test('un cambio de precio no restaura stock descontado por una venta', async () => {
  await db.execute({ sql: 'UPDATE products SET stock=4 WHERE id=?', args: [product.id] })
  await updateProductService(product.id, { before: product, after: { ...product, salePrice: 300 } })
  expect((await rows('products'))[0]).toMatchObject({ stock: 4, salePrice: 300 })
})

test('rechaza un ajuste de stock obsoleto sin modificar otros campos', async () => {
  await db.execute({ sql: 'UPDATE products SET stock=4 WHERE id=?', args: [product.id] })
  await expect(updateProductService(product.id, { before: product, after: { ...product, title: 'Cambio', stock: 9 } })).rejects.toMatchObject({ statusCode: 409 })
  expect((await rows('products'))[0]).toMatchObject({ stock: 4, title: product.title })
})

test('intercambia el código principal conservando los ID existentes', async () => {
  const codes = [{ code: 'B', type: 'MAIN', isMain: true }, { code: 'A', type: 'BARCODE_INTERNAL', isMain: false }]
  await updateProductService(product.id, { before: product, after: { ...product, codes } })
  const result = await rows('productCodes')
  expect(result.find(row => row.code === 'B')).toMatchObject({ id: codeIds[1], isMain: 1 })
  expect(result.find(row => row.code === 'A')).toMatchObject({ id: codeIds[0], isMain: 0 })
})

test('rechaza códigos repetidos y ausencia de código principal', async () => {
  for (const codes of [[], [...product.codes, product.codes[0]]]) {
    await expect(updateProductService(product.id, { before: product, after: { ...product, codes } })).rejects.toMatchObject({ statusCode: 400 })
  }
  expect(await rows('productCodes')).toHaveLength(2)
})

test('reordena y quita imágenes sin volver a subirlas', async () => {
  await updateProductService(product.id, { before: product, after: product, images: { before: imageIds, after: [...imageIds].reverse() } })
  expect((await rows('productImages')).find(row => row.id === imageIds[1])).toMatchObject({ position: 0 })
  await updateProductService(product.id, { before: product, after: product, images: { before: [...imageIds].reverse(), after: [imageIds[0]] } })
  expect(await rows('productImages')).toHaveLength(1)
  expect((await rows('productImages'))[0]).toMatchObject({ id: imageIds[0], position: 0 })
})

test('preflight CORS y edición por PUT mediante el router HTTP', async () => {
  const { default: express } = await import('express')
  const { corsMiddleware } = await import('@/config/cors')
  const { productsRouter } = await import('@/routers/productsRouter')
  const { once } = await import('node:events')
  const app = express()
  const origin = 'http://localhost:4321'
  app.use(corsMiddleware({ acceptedOrigins: [origin] }))
  app.use('/products', productsRouter)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Servidor de pruebas sin puerto')
    const url = `http://127.0.0.1:${address.port}/products/${product.id}`
    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type'
      }
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin)
    expect(preflight.headers.get('Access-Control-Allow-Methods')?.split(',').map(value => value.trim())).toContain('PUT')

    const edited = { ...product, title: 'Editado mediante HTTP' }
    const response = await fetch(url, {
      method: 'PUT',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ before: product, after: edited })
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin)
    expect(await response.json()).toMatchObject({ success: true, id: product.id })

    const form = new FormData()
    form.append('product', JSON.stringify({
      before: edited, after: edited,
      images: { before: imageIds, after: [...imageIds].reverse() }
    }))
    const multipart = await fetch(url, { method: 'PUT', headers: { Origin: origin }, body: form })
    expect(multipart.status).toBe(200)
    expect((await rows('productImages')).find(row => row.id === imageIds[1])).toMatchObject({ position: 0 })
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
