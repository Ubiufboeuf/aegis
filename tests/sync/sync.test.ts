import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient, type Client } from '@libsql/client'
import { readSyncHead } from '@/sync/head'
import { migrateSync } from '@/sync/migration'
import { pullSync } from '@/sync/service'

let db: Client
let directory: string
const id = crypto.randomUUID()
const code = crypto.randomUUID()
const saleId = crypto.randomUUID()

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'zenith-sync-'))
  db = createClient({ url: 'file:' + join(directory, 'test.db') })
  await db.executeMultiple(`
    CREATE TABLE products (id TEXT PRIMARY KEY, title TEXT, subtitle TEXT DEFAULT '', provider TEXT DEFAULT '', brand TEXT DEFAULT '', category TEXT DEFAULT '', costPrice INTEGER, costCurrency TEXT, salePrice INTEGER, saleCurrency TEXT, stock REAL, requestHash TEXT);
    CREATE TABLE productCodes (id TEXT PRIMARY KEY, productId TEXT, code TEXT, type TEXT, isMain INTEGER);
    CREATE TABLE productImages (id TEXT PRIMARY KEY, productId TEXT, position INTEGER);
    CREATE TABLE sales (id TEXT PRIMARY KEY, createdAt TEXT, lastModified TEXT, total INTEGER, subtotal INTEGER, totalDiscount INTEGER DEFAULT 0, generalDiscount INTEGER DEFAULT 0, generalDiscountType TEXT DEFAULT '%', generalDiscountAmount INTEGER DEFAULT 0, taxableNet INTEGER DEFAULT 0, exemptNet INTEGER DEFAULT 0, ivaAmount INTEGER DEFAULT 0, currency TEXT, exchangeRate REAL, status TEXT, paymentStatus TEXT, documentType TEXT, saleType TEXT, documentSerie TEXT, documentNumber TEXT, clientId TEXT, userId TEXT, requestId TEXT, requestHash TEXT);
    CREATE TABLE salePayments (id TEXT PRIMARY KEY, saleId TEXT, paymentMethod TEXT);
  `)
  await db.execute({ sql: "INSERT INTO products (id,title,costPrice,costCurrency,salePrice,saleCurrency,stock,requestHash) VALUES (?, 'A', 10, 'UYU', 20, 'USD', 5, 'secret')", args: [id] })
  await db.execute({ sql: "INSERT INTO productCodes VALUES (?, ?, '001', 'MAIN', 1)", args: [code, id] })
  await migrateSync(db)
})
afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }) })

async function page (resource: 'products' | 'sales', epoch?: string, cursor = 0, limit = 100) {
  const result = await pullSync(db, resource, epoch, cursor, limit)
  if ('reset' in result) throw new Error('Reinicio inesperado')
  return result
}

test('initial snapshot, idempotent migration and empty delta', async () => {
  const first = await page('products')
  expect(first.changes).toHaveLength(1)
  expect(first.changes[0]?.value).toMatchObject({ id, stock: 5, coverImageId: null, codes: [{ id: code, code: '001', isMain: true }] })
  expect(first.changes[0]?.value).not.toHaveProperty('requestHash')
  await migrateSync(db)
  const second = await page('products', first.epoch, first.cursor)
  expect(second.changes).toEqual([])
  expect(second.cursor).toBe(first.cursor)
})

test('updates, code and image changes coalesce; deletion is explicit', async () => {
  const first = await page('products')
  const image = crypto.randomUUID()
  await db.batch([
    { sql: 'UPDATE products SET stock = stock - 2 WHERE id = ?', args: [id] },
    { sql: "UPDATE productCodes SET code = '002' WHERE id = ?", args: [code] },
    { sql: 'INSERT INTO productImages VALUES (?, ?, 0)', args: [image, id] }
  ], 'write')
  const next = await page('products', first.epoch, first.cursor)
  expect(next.changes).toHaveLength(1)
  expect(next.changes[0]?.value).toMatchObject({ stock: 3, coverImageId: image, codes: [{ code: '002' }] })
  await db.execute({ sql: 'DELETE FROM products WHERE id = ?', args: [id] })
  const deleted = await page('products', next.epoch, next.cursor)
  expect(deleted.changes[0]).toMatchObject({ id, value: null })
})

test('rollback does not publish changes', async () => {
  const first = await page('products')
  const tx = await db.transaction('write')
  await tx.execute({ sql: 'UPDATE products SET stock = 99 WHERE id = ?', args: [id] })
  await tx.rollback()
  tx.close()
  expect((await page('products', first.epoch, first.cursor)).changes).toEqual([])
})

test('moving an entity while paginating does not lose it', async () => {
  const other = crypto.randomUUID()
  await db.execute({ sql: "INSERT INTO products (id,title,costPrice,costCurrency,salePrice,saleCurrency,stock) VALUES (?, 'B', 10, 'UYU', 20, 'USD', 5)", args: [other] })
  const first = await page('products', undefined, 0, 1)
  expect(first.hasMore).toBe(true)
  await db.execute({ sql: 'UPDATE products SET stock = 2 WHERE id = ?', args: [first.changes[0]!.id] })
  const second = await page('products', first.epoch, first.cursor, 1)
  const third = await page('products', first.epoch, second.cursor, 1)
  expect(second.changes[0]?.id).toBe(other)
  expect(third.changes[0]?.id).toBe(id)
  expect(third.changes[0]?.value).toMatchObject({ stock: 2 })
})

test('sale summary and payment methods are synced without request metadata', async () => {
  await db.batch([
    { sql: "INSERT INTO sales (id, createdAt,lastModified,total,subtotal,currency,exchangeRate,status,paymentStatus,documentType,saleType,requestHash) VALUES (?, '2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z',20,20,'UYU',1,'COMPLETED','PAID','RECEIPT','IMMEDIATE','secret')", args: [saleId] },
    { sql: "INSERT INTO salePayments VALUES (?, ?, 'CASH')", args: [crypto.randomUUID(), saleId] },
    { sql: 'UPDATE products SET stock = stock - 1 WHERE id = ?', args: [id] }
  ], 'write')
  const first = await page('sales')
  expect(first.changes[0]?.value).toMatchObject({ id: saleId, total: 20, paymentMethods: ['CASH'] })
  expect(first.changes[0]?.value).not.toHaveProperty('requestHash')
  expect((await page('products')).changes[0]?.value).toMatchObject({ stock: 4 })
  await db.execute({ sql: "UPDATE salePayments SET paymentMethod = 'BANK_TRANSFER' WHERE saleId = ?", args: [saleId] })
  expect((await page('sales', first.epoch, first.cursor)).changes[0]?.value).toMatchObject({ paymentMethods: ['BANK_TRANSFER'] })
})

test('epoch changes require a complete rebuild', async () => {
  const first = await page('products')
  await migrateSync(db, true)
  expect(await pullSync(db, 'products', first.epoch, first.cursor, 100)).toMatchObject({ reset: true })
  const next = await page('products')
  expect(next.epoch).not.toBe(first.epoch)
  expect(next.changes).toHaveLength(1)
})

test('the shared head follows committed journal changes and epoch resets', async () => {
  const first = await readSyncHead(db)
  expect(first.revisions.products).toBeGreaterThan(0)
  expect(first.revisions.sales).toBe(0)
  await db.execute({ sql: 'UPDATE products SET stock = 8 WHERE id = ?', args: [id] })
  const next = await readSyncHead(db)
  expect(next.epoch).toBe(first.epoch)
  expect(next.revisions.products).toBeGreaterThan(first.revisions.products)
  expect(next.revisions.sales).toBe(0)
  await migrateSync(db, true)
  expect((await readSyncHead(db)).epoch).not.toBe(first.epoch)
})
