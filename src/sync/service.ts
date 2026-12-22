import type { Client, Row, Transaction } from '@libsql/client'
import { ProductCodeSchema, ProductListItemSchema } from '@/schemas/productsSchemas'
import { SaleSchema } from '@/schemas/salesSchemas'
import { PAYMENT_METHODS } from '@/lib/constants/paymentsConstants'

import type { SyncResource } from './head'
export type { SyncResource } from './head'

async function products (tx: Transaction, ids: string[]) {
  const placeholders = ids.map(() => '?').join(', ')
  const [products, codes] = await tx.batch([
    { sql: `SELECT p.*, (SELECT id FROM productImages WHERE productId = p.id AND position = 0) AS coverImageId
      FROM products p WHERE p.id IN (${placeholders})`, args: ids },
    { sql: `SELECT * FROM productCodes WHERE productId IN (${placeholders}) ORDER BY id`, args: ids }
  ])
  const indexed = new Map<string, ReturnType<typeof ProductCodeSchema.parse>[]>()
  for (const row of codes!.rows) {
    const code = ProductCodeSchema.parse(row)
    const entries = indexed.get(code.productId) ?? []
    entries.push(code)
    indexed.set(code.productId, entries)
  }
  return new Map(products!.rows.map(row => {
    const product = ProductListItemSchema.parse(row)
    return [product.id, { ...product, codes: indexed.get(product.id) ?? [] }]
  }))
}

async function sales (tx: Transaction, ids: string[]) {
  const placeholders = ids.map(() => '?').join(', ')
  const [sales, payments] = await tx.batch([
    { sql: `SELECT * FROM sales WHERE id IN (${placeholders})`, args: ids },
    { sql: `SELECT DISTINCT saleId, paymentMethod FROM salePayments WHERE saleId IN (${placeholders})`, args: ids }
  ])
  const indexed = new Map<string, string[]>()
  for (const row of payments!.rows) {
    const id = String(row.saleId)
    const method = String(row.paymentMethod)
    if (!PAYMENT_METHODS.some(value => value === method)) throw new Error('Método de pago inválido en Sync')
    const entries = indexed.get(id) ?? []
    entries.push(method)
    indexed.set(id, entries)
  }
  return new Map(sales!.rows.map(row => {
    const sale = SaleSchema.parse(row)
    return [sale.id, { ...sale, paymentMethods: indexed.get(sale.id) ?? [] }]
  }))
}

export async function pullSync (db: Client, resource: SyncResource, epoch: string | undefined, cursor: number, limit: number) {
  const tx = await db.transaction('read')
  try {
    const meta = await tx.execute('SELECT epoch FROM syncMeta WHERE id = 1')
    const currentEpoch = String(meta.rows[0]?.epoch ?? '')
    if (!currentEpoch) throw new Error('Sync requiere la migración')
    const head = await tx.execute({
      sql: 'SELECT COALESCE(MAX(revision), 0) AS revision FROM syncChanges WHERE resource = ?',
      args: [resource]
    })
    if ((epoch && epoch !== currentEpoch) || cursor > Number(head.rows[0]?.revision)) {
      return { version: 1, reset: true as const, epoch: currentEpoch }
    }

    const result = await tx.execute({
      sql: 'SELECT revision, entityId FROM syncChanges WHERE resource = ? AND revision > ? ORDER BY revision LIMIT ?',
      args: [resource, cursor, limit + 1]
    })
    const page: Row[] = result.rows.slice(0, limit)
    const ids = page.map(row => String(row.entityId))
    const entities = ids.length
      ? await (resource === 'products' ? products(tx, ids) : sales(tx, ids))
      : new Map()
    return {
      version: 1, epoch: currentEpoch, resource,
      cursor: Number(page.at(-1)?.revision ?? cursor),
      hasMore: result.rows.length > limit,
      changes: page.map(row => ({
        id: String(row.entityId), revision: Number(row.revision),
        value: entities.get(String(row.entityId)) ?? null
      }))
    }
  } finally {
    if (!tx.closed) await tx.rollback()
    tx.close()
  }
}
