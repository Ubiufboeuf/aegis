import { db } from '@/config/db'
import { getStorage } from '@/config/storage'
import { HttpError } from '@/errors/HttpError'
import { ProductImagesRowSchema } from '@/schemas/dbSchemas'

export async function getProductImagesService (productId: string) {
  const product = await db.execute({
    sql: 'SELECT id FROM products WHERE id = ?',
    args: [productId]
  })

  if (!product.rows.length) {
    throw new HttpError('No se encontró el producto', null, 404)
  }

  const result = await db.execute({
    sql: `
      SELECT * FROM productImages
      WHERE productId = ?
      ORDER BY position
    `,
    args: [productId]
  })

  return result.rows.map((row) => {
    const image = ProductImagesRowSchema.parse(row)

    return {
      id: image.id,
      contentType: image.contentType,
      byteSize: image.byteSize,
      position: image.position
    }
  })
}

export async function getProductImageService (productId: string, imageId: string) {
  const result = await db.execute({
    sql: `
      SELECT * FROM productImages
      WHERE productId = ? AND id = ?
    `,
    args: [productId, imageId]
  })

  if (!result.rows.length) {
    throw new HttpError('No se encontró la imagen', null, 404)
  }

  const image = ProductImagesRowSchema.parse(result.rows[0])

  try {
    const file = getStorage().file(image.objectKey)
    const data = Buffer.from(await file.arrayBuffer())

    return {
      data,
      contentType: image.contentType
    }
  } catch (err) {
    console.error(err)

    throw new HttpError('No se pudo recuperar la imagen', null, 502)
  }
}
