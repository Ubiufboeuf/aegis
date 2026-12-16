import { createHash } from 'node:crypto'
import { CreateProductSchema } from '@/schemas/productsSchemas'
import type { CreateProduct } from '@/types/productsTypes'

export function getProductRequestHash (payload: CreateProduct): string {
  const normalized = CreateProductSchema.parse(payload)

  return createHash('sha256')
    .update(JSON.stringify(normalized))
    .digest('hex')
}
