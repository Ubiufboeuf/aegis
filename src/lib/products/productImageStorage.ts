import z from 'zod'
import { createHash } from 'node:crypto'
import { getStorage } from '@/config/storage'
import { HttpError } from '@/errors/HttpError'
import { MAX_PRODUCT_IMAGES, MAX_IMAGE_BYTES } from '@/lib/constants/imageConstants'
import { prepareProductImage } from './prepareProductImage'
import type { ProductImage, ProductImageInput, ProductImageManifestEntry } from '@/types/productsTypes'

export function getProductImageManifest (images: ProductImageInput[]): ProductImageManifestEntry[] {
  if (images.length > MAX_PRODUCT_IMAGES) {
    throw new HttpError('Demasiadas imágenes', null, 400)
  }

  const ids = new Set<string>()
  const manifest: ProductImageManifestEntry[] = []

  for (const { id, data } of images) {
    if (!z.uuid({ version: 'v4' }).safeParse(id).success || ids.has(id)) {
      throw new HttpError('Identificador de imagen inválido o repetido', null, 400)
    }

    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_IMAGE_BYTES) {
      throw new HttpError('Tamaño de imagen inválido', null, 400)
    }

    ids.add(id)

    manifest.push({
      id,
      sha256: createHash('sha256').update(data).digest('hex')
    })
  }

  return manifest
}

export async function storeProductImages (productId: string, images: ProductImageInput[]): Promise<ProductImage[]> {
  if (!images.length) return []

  const prepared: { data: Buffer; image: ProductImage }[] = []

  for (const [position, input] of images.entries()) {
    const { data, contentType, byteSize, sha256 } = await prepareProductImage(input.data)

    prepared.push({
      data,
      image: {
        id: input.id,
        productId,
        objectKey: `products/${productId}/${input.id}/${sha256}.webp`,
        contentType,
        byteSize,
        sha256,
        position
      }
    })
  }

  const storage = getStorage()

  for (const { data, image } of prepared) {
    await storage.file(image.objectKey).write(data, {
      type: image.contentType
    })
  }

  return prepared.map(({ image }) => image)
}
