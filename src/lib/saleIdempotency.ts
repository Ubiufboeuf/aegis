import { createHash } from 'node:crypto'
import { SalePayloadSchema } from '@/schemas/salesSchemas'
import type { SalePayload } from '@/types/salesTypes'

export function getSaleRequestHash (payload: SalePayload): string {
  const normalized = SalePayloadSchema.parse(payload)

  const content = {
    ...normalized,
    details: normalized.details.map((detail) => ({
      ...detail,
      snapshot: undefined
    }))
  }

  return createHash('sha256')
    .update(JSON.stringify(content))
    .digest('hex')
}
