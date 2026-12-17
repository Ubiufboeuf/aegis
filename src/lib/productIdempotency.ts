import { createHash } from 'node:crypto'
import { CreateProductSchema } from '@/schemas/productsSchemas'
import type { CreateProduct, ProductImageManifestEntry } from '@/types/productsTypes'

export function getProductRequestHash (payload: CreateProduct, images: ProductImageManifestEntry[] = []): string {
  const normalized = CreateProductSchema.parse(payload)

  const data = images.length
    ? { ...normalized, images }
    : normalized

  return createHash('sha256')
    .update(JSON.stringify(data))
    .digest('hex')
}
