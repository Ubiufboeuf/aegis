import assert from 'node:assert/strict'
import sharp from 'sharp'
import { connectToDB, db } from '@/config/db'
import { getStorage } from '@/config/storage'
import { createProductService } from '@/services/productsService'
import { prepareProductImage } from '@/lib/products/prepareProductImage'
import { getProductThumbnailKey } from '@/lib/products/productImageStorage'
import { THUMBNAIL_DIMENSION } from '@/lib/constants/imageConstants'

if (process.env.DB !== 'local' || process.env.R2_BUCKET !== 'zenith-dev') {
  throw new Error('Esta prueba requiere la BD local y el bucket zenith-dev')
}

await connectToDB()

const storage = getStorage()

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

const images = []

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

const keys: string[] = []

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

try {
  for (const image of images) {
    const { sha256 } = await prepareProductImage(image.data)
    const objectKey = `products/${product.id}/${image.id}/${sha256}.webp`
    keys.push(objectKey, getProductThumbnailKey(objectKey))
  }

  const first = await createProductService(product, images)

  assert.equal(first.success, true, JSON.stringify(first))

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
  }

  console.log('✓ Creación de producto con imágenes')

  const retry = await createProductService(product, images)

  assert.deepEqual(retry, first)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Reintento idempotente')

  const conflict = await createProductService(product, [...images].reverse())

  assert.equal(conflict.success, false)

  if (!conflict.success) {
    assert.equal(conflict.status, 409)
  }

  assert.deepEqual(await getImages(), stored)

  console.log('✓ Conflicto al modificar el orden de las imágenes')

  const [a, b] = await Promise.all([
    createProductService(product, images),
    createProductService(product, images)
  ])

  assert.deepEqual(a, first)
  assert.deepEqual(b, first)
  assert.deepEqual(await getImages(), stored)

  console.log('✓ Reintentos simultáneos')

  console.log('\nTodas las comprobaciones superadas')
} finally {
  try {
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
  } finally {
    db.close()
  }
}
