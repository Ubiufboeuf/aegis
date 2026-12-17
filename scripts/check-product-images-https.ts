import assert from 'node:assert/strict'
import sharp from 'sharp'
import { connectToDB, db } from '@/config/db'
import { getStorage } from '@/config/storage'
import { prepareProductImage } from '@/lib/products/prepareProductImage'
import type { ProductImageInput } from '@/types/productsTypes'
import { getProductThumbnailKey } from '@/lib/products/productImageStorage'
import { THUMBNAIL_DIMENSION } from '@/lib/constants/imageConstants'

if (process.env.DB !== 'local' || process.env.R2_BUCKET !== 'zenith-dev') {
  throw new Error('Esta prueba requiere la BD local y el bucket zenith-dev')
}

await connectToDB()

const storage = getStorage()
const endpoint = `https://127.0.0.1:${process.env.PORT ?? 8080}/products`

const product = {
  id: crypto.randomUUID(),
  title: 'Producto de prueba con imágenes',
  costPrice: 1000,
  costCurrency: 'UYU',
  salePrice: 1500,
  saleCurrency: 'UYU',
  stock: 10,
  codes: [{
    code: 'TEST-IMAGE-001',
    type: 'MAIN' as const,
    isMain: true
  }]
}

const images: ProductImageInput[] = []

for (const background of ['#ff0000', '#0000ff']) {
  const data = await sharp({
    create: {
      width: 200,
      height: 200,
      channels: 3,
      background
    }
  }).png().toBuffer()

  images.push({
    id: crypto.randomUUID(),
    data
  })
}

async function sendProduct (data: typeof product, files: ProductImageInput[]) {
  const form = new FormData()

  form.append('product', JSON.stringify(data))

  for (const image of files) {
    const blob = new Blob([new Uint8Array(image.data)], {
      type: 'image/png'
    })

    form.append('images', blob, image.id)
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    body: form
  })

  const body = await response.json()

  assert.ok(body !== null && typeof body === 'object' && 'success' in body)

  return {
    status: response.status,
    body
  }
}

async function getImages () {
  const result = await db.execute({
    sql: `
      SELECT * FROM productImages
      WHERE productId = ?
      ORDER BY position
    `,
    args: [product.id]
  })

  return result.rows
}

const keys: string[] = []

try {
  await getImages()

  console.log(`Producto de prueba: ${product.id}\n`)

  for (const image of images) {
    const { sha256 } = await prepareProductImage(image.data)
    const objectKey = `products/${product.id}/${image.id}/${sha256}.webp`
    keys.push(objectKey, getProductThumbnailKey(objectKey))
  }

  // Creación del producto

  const first = await sendProduct(product, images)

  assert.ok(first.status >= 200 && first.status < 300, JSON.stringify(first))
  assert.equal(first.body.success, true)

  const stored = await getImages()

  assert.equal(stored.length, 2)
  assert.equal(stored[0]?.id, images[0]?.id)
  assert.equal(stored[1]?.id, images[1]?.id)
  assert.equal(stored[0]?.position, 0)
  assert.equal(stored[1]?.position, 1)

  for (const image of stored) {
    const file = storage.file(String(image.objectKey))

    assert.equal(await file.exists(), true)

    const data = Buffer.from(await file.arrayBuffer())
    const metadata = await sharp(data).metadata()

    assert.equal(metadata.format, 'webp')
    assert.equal(data.length, Number(image.byteSize))
    const thumbnailKey = getProductThumbnailKey(String(image.objectKey))
    const thumbnailFile = storage.file(thumbnailKey)

    assert.notEqual(thumbnailKey, image.objectKey)
    assert.equal(await thumbnailFile.exists(), true)

    const thumbnailData = Buffer.from(await thumbnailFile.arrayBuffer())
    const thumbnailMetadata = await sharp(thumbnailData).metadata()

    assert.equal(thumbnailMetadata.format, 'webp')
    assert.equal(thumbnailMetadata.width, THUMBNAIL_DIMENSION)
    assert.equal(thumbnailMetadata.height, THUMBNAIL_DIMENSION)
    assert.ok(thumbnailData.length > 0)

    console.log(`✓ Miniatura WebP: ${thumbnailData.length} bytes`)

    const thumbnailUrl = `${endpoint}/${product.id}/images/${image.id}/thumbnail`

    const thumbnailResponse = await fetch(thumbnailUrl)

    assert.equal(thumbnailResponse.status, 200)
    assert.equal(thumbnailResponse.headers.get('content-type'), 'image/webp')

    const servedThumbnail = Buffer.from(await thumbnailResponse.arrayBuffer())

    assert.deepEqual(servedThumbnail, thumbnailData)

    console.log('✓ Recuperación de miniatura mediante HTTPS')

    // Simular una imagen creada antes de implementar las miniaturas
    await thumbnailFile.delete()

    assert.equal(await thumbnailFile.exists(), false)

    const regeneratedResponse = await fetch(thumbnailUrl)

    assert.equal(regeneratedResponse.status, 200)
    assert.equal(regeneratedResponse.headers.get('content-type'), 'image/webp')

    const regeneratedData = Buffer.from(await regeneratedResponse.arrayBuffer())

    assert.equal(await thumbnailFile.exists(), true)
    assert.deepEqual(regeneratedData, thumbnailData)
    assert.deepEqual(Buffer.from(await thumbnailFile.arrayBuffer()), regeneratedData)
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), data)

    console.log('✓ Regeneración de miniatura sin modificar el original')
  }

  console.log('✓ Creación de producto con imágenes')

  const galleryResponse = await fetch(`${endpoint}/${product.id}/images`)

  assert.equal(galleryResponse.status, 200)

  assert.deepEqual(await galleryResponse.json(), {
    success: true,
    images: stored.map((image) => ({
      id: image.id,
      contentType: image.contentType,
      byteSize: image.byteSize,
      position: image.position
    }))
  })

  console.log('✓ Consulta de galería ordenada')

  for (const image of stored) {
    const response = await fetch(`${endpoint}/${product.id}/images/${image.id}`)

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/webp')

    const data = Buffer.from(await response.arrayBuffer())
    const original = Buffer.from(
      await storage.file(String(image.objectKey)).arrayBuffer()
    )

    assert.deepEqual(data, original)
  }

  console.log('✓ Recuperación de imágenes mediante HTTPS')

  const missingImage = await fetch(
    `${endpoint}/${product.id}/images/${crypto.randomUUID()}`
  )

  assert.equal(missingImage.status, 404)

  console.log('✓ Manejo de imágenes inexistentes')

  // Reintento idempotente

  const retry = await sendProduct(product, images)

  assert.deepEqual(retry, first)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Reintento idempotente')

  // Conflicto al modificar las imágenes

  const conflict = await sendProduct(product, [...images].reverse())

  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.success, false)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Conflicto al modificar el orden de las imágenes')

  // Reintentos simultáneos

  const [a, b] = await Promise.all([
    sendProduct(product, images),
    sendProduct(product, images)
  ])

  assert.deepEqual(a, first)
  assert.deepEqual(b, first)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Reintentos simultáneos')

  // Formulario inválido

  const invalidForm = new FormData()

  invalidForm.append('product', '{invalid json}')

  const invalidResponse = await fetch(endpoint, {
    method: 'POST',
    body: invalidForm
  })

  assert.equal(invalidResponse.status, 400)

  console.log('✓ Rechazo de formularios inválidos')

  // Compatibilidad con JSON

  const jsonConflict = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(product)
  })

  assert.equal(jsonConflict.status, 409)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Compatibilidad con solicitudes JSON')

  console.log('\nTodas las comprobaciones superadas')
} finally {
  try {
    if (keys.length > 0) {
      await db.batch([
        {
          sql: 'DELETE FROM productImages WHERE productId = ?',
          args: [product.id]
        },
        {
          sql: 'DELETE FROM productCodes WHERE productId = ?',
          args: [product.id]
        },
        {
          sql: 'DELETE FROM productEvents WHERE productId = ?',
          args: [product.id]
        },
        {
          sql: 'DELETE FROM products WHERE id = ?',
          args: [product.id]
        }
      ], 'write')

      for (const key of keys) {
        await storage.file(key).delete()
      }

      console.log('Datos de prueba eliminados')
    }
  } finally {
    db.close()
  }
}
