import { z } from 'zod'

const uuid = z.uuid()
const code = z.string().trim().min(1).max(128)
const version = { draftId: uuid, revision: z.int().nonnegative() }
const currency = z.enum(['UYU', 'USD', 'EUR'])
const line = z.strictObject({
  id: uuid, title: z.string().max(512), enabled: z.boolean(),
  quantity: z.number(), discount: z.number(), price: z.number(), currency
})

const snapshot = z.strictObject({
  ...version, undo: z.boolean().optional(), paused: z.boolean(), total: z.number(), currency,
  items: z.array(line).max(300)
})

const request = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('catalog:scan'), data: z.strictObject({ code }) }),
  z.strictObject({ event: z.literal('product:code'), data: z.strictObject({ editor: uuid, code, target: z.enum(['MAIN','BARCODE_INTERNAL','BARCODE_PROVIDER','QR_INTERNAL']) }) }),
  z.strictObject({ event: z.literal('product:undo'), data: z.strictObject(version) }),
  z.strictObject({ event: z.literal('sale:read'), data: z.null() }),
  z.strictObject({ event: z.literal('product:scan'), data: z.strictObject({ ...version, code, productId: uuid.optional() }) }),
  z.strictObject({ event: z.literal('thunder:query'), data: z.strictObject({ ...version, query: z.string().trim().min(1).max(250) }) }),
  z.strictObject({ event: z.literal('thunder:apply'), data: z.strictObject({ ...version, planId: uuid, ids: z.array(uuid).min(1).max(300) }) })
])

const preview = z.strictObject({
  ...version, planId: uuid, field: z.enum(['price', 'quantity', 'discount']),
  rows: z.array(z.strictObject({
    id: uuid, previous: z.number(), next: z.number().optional(), error: z.string().max(512).optional()
  })).max(300)
})

const error = z.strictObject({ error: z.string().max(512) })
const receipt = z.strictObject({ value: z.string().max(512) }).or(error)

const scanMatch = z.strictObject({
  id: uuid, title: z.string().max(512), subtitle: z.string().max(512),
  brand: z.string().max(128), mainCode: z.string().max(128),
  salePrice: z.number(), saleCurrency: currency, stock: z.number()
})

export const action = {
  request,
  result: {
    'sale:read': z.strictObject({ value: snapshot }).or(error),
    'thunder:query': z.strictObject({ value: preview }).or(error),
    'thunder:apply': receipt,
    'catalog:scan': receipt,
    'product:code': receipt,
    'product:undo': receipt,
    'product:scan': receipt.or(z.strictObject({ value: z.strictObject({ matches: z.array(scanMatch).min(2) }) }))
  },
  update: z.union([snapshot, z.null()])
}
