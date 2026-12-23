import { db } from '@/config/db'
import { HttpError } from '@/errors/HttpError'
import { CreateProductSchema, CreateProductCodeSchema } from '@/schemas/productsSchemas'
import { notifySyncCommit } from '@/sync/commits'
import { PRODUCT_EVENTS } from '@/lib/constants/productsConstants'
import type { CreateProduct, ProductImageInput, ProductImage } from '@/types/productsTypes'
import type { InStatement } from '@libsql/client'
import z from 'zod'
import { MAX_PRODUCT_IMAGES } from '@/lib/constants/imageConstants'

const imageIds = z.array(z.uuid({ version: 'v4' })).max(MAX_PRODUCT_IMAGES)
  .refine(ids => new Set(ids).size === ids.length, 'Imágenes repetidas')

const UpdateSchema = z.strictObject({
  before: z.strictObject({
    ...CreateProductSchema.shape,
    title: z.string(),
    subtitle: z.string(),
    brand: z.string(),
    provider: z.string(),
    category: z.string(),
    costPrice: z.int(),
    salePrice: z.int(),
    codes: z.array(z.strictObject({ ...CreateProductCodeSchema.shape, code: z.string() }))
  }),
  after: CreateProductSchema,
  images: z.strictObject({ before: imageIds, after: imageIds }).optional()
})

const groups = [
  { keys: ['title', 'subtitle', 'brand', 'category', 'provider'], event: PRODUCT_EVENTS.DESCRIPTION_CHANGE },
  { keys: ['costPrice', 'costCurrency'], event: PRODUCT_EVENTS.PRICE_COST_CHANGE },
  { keys: ['salePrice', 'saleCurrency'], event: PRODUCT_EVENTS.PRICE_SALE_CHANGE },
  { keys: ['stock'], event: PRODUCT_EVENTS.STOCK_ADJUSTMENT }
] as const

type Code = CreateProduct['codes'][number]

function canonicalCodes (codes: Code[]) {
  return JSON.stringify(codes.map(({ code, type, isMain }) => ({ code, type, isMain }))
    .sort((a, b) => a.code.localeCompare(b.code) || a.type.localeCompare(b.type) || Number(a.isMain) - Number(b.isMain)))
}

function conflict (): never {
  throw new HttpError('El producto cambió desde que empezaste a editarlo. Volvé a abrir la edición para revisar los cambios.', null, 409)
}

export async function updateProductService (id: string, data: unknown, uploads: ProductImageInput[] = []) {
  const parsed = UpdateSchema.safeParse(data)
  if (!parsed.success) throw new HttpError(parsed.error.issues.map(issue => issue.message).join('\n'), null, 400)
  const { before, after, images } = parsed.data
  if (before.id !== id || after.id !== id) throw new HttpError('Identificador de producto inválido', null, 400)

  let stored: ProductImage[] = []
  if (images) {
    const added = images.after.filter(imageId => !images.before.includes(imageId))
    if (uploads.length !== added.length || added.some(imageId => !uploads.some(upload => upload.id === imageId))) {
      throw new HttpError('Los archivos no coinciden con la galería solicitada', null, 400)
    }
    if (uploads.length) {
      // Upload before obtaining the SQLite write lock. The SQL transaction
      // publishes metadata only after all files have been stored.
      const { getProductImageManifest, storeProductImages } = await import('@/lib/products/productImageStorage')
      getProductImageManifest(uploads)
      const exists = await db.execute({ sql: 'SELECT id FROM products WHERE id = ?', args: [id] })
      if (!exists.rows.length) throw new HttpError('No se encontró el producto', null, 404)
      stored = await storeProductImages(id, uploads)
    }
  } else if (uploads.length) throw new HttpError('Falta la configuración de imágenes', null, 400)

  const tx = await db.transaction('write')
  try {
    const { rows: [current] } = await tx.execute({ sql: 'SELECT * FROM products WHERE id = ?', args: [id] })
    if (!current) throw new HttpError('No se encontró el producto', null, 404)
    const { rows } = await tx.execute({ sql: 'SELECT * FROM productCodes WHERE productId = ?', args: [id] })
    const currentCodes = rows.map(row => ({
      id: String(row.id), code: String(row.code), type: row.type as Code['type'], isMain: Number(row.isMain) === 1
    }))
    const statements: InStatement[] = []
    const now = new Date().toISOString()

    for (const group of groups) {
      // Price and its currency are one logical value, while independent
      // groups can be edited without overwriting a concurrent change.
      const keys = group.keys
      const oldValues = keys.map(key => before[key])
      const newValues = keys.map(key => after[key])
      if (oldValues.every((value, i) => value === newValues[i])) continue
      if (keys.every(key => current[key] === after[key])) continue // safe retry
      if (!keys.every(key => current[key] === before[key])) conflict()

      statements.push({
        sql: 'UPDATE products SET ' + keys.map(key => key + ' = ?').join(', ') + ' WHERE id = ?',
        args: [...newValues, id]
      }, {
        sql: 'INSERT INTO productEvents(id, productId, eventType, previousValue, newValue, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
        args: [crypto.randomUUID(), id, group.event,
          JSON.stringify(Object.fromEntries(keys.map(key => [key, before[key]]))),
          JSON.stringify(Object.fromEntries(keys.map(key => [key, after[key]]))), now]
      })

      if (group.event === PRODUCT_EVENTS.STOCK_ADJUSTMENT) {
        statements.push({
          sql: `INSERT INTO stockMovements(id, productId, saleId, type, quantityDelta, stockBefore, stockAfter, createdAt)
                VALUES (?, ?, NULL, 'ADJUSTMENT', ?, ?, ?, ?)`,
          args: [crypto.randomUUID(), id, after.stock - before.stock, before.stock, after.stock, now]
        }, {
          sql: 'UPDATE packageLinks SET revision = revision + 1 WHERE productId = ? OR boxId = ?',
          args: [id, id]
        })
      }
    }

    const previousCodes = canonicalCodes(before.codes)
    const desiredCodes = canonicalCodes(after.codes)
    const existingCodes = canonicalCodes(currentCodes)
    if (previousCodes !== desiredCodes && existingCodes !== desiredCodes) {
      if (existingCodes !== previousCodes) conflict()

      // Keep IDs for codes whose actual value remains. Remove or demote the
      // old principal first so the partial unique index remains satisfied.
      for (const code of currentCodes) {
        const next = after.codes.find(item => item.code === code.code)
        if (!next) {
          statements.push({ sql: 'DELETE FROM productCodes WHERE id = ? AND productId = ?', args: [code.id, id] })
        } else if (!next.isMain && (next.type !== code.type || code.isMain)) {
          statements.push({
            sql: 'UPDATE productCodes SET type = ?, isMain = 0 WHERE id = ? AND productId = ?',
            args: [next.type, code.id, id]
          })
        }
      }
      for (const next of after.codes) {
        const existing = currentCodes.find(code => code.code === next.code)
        if (!existing) {
          statements.push({
            sql: 'INSERT INTO productCodes(id, productId, code, type, isMain) VALUES (?, ?, ?, ?, ?)',
            args: [crypto.randomUUID(), id, next.code, next.type, next.isMain ? 1 : 0]
          })
        } else if (next.isMain && !existing.isMain) {
          statements.push({
            sql: 'UPDATE productCodes SET type = ?, isMain = 1 WHERE id = ? AND productId = ?',
            args: [next.type, existing.id, id]
          })
        }
      }
    }

    if (images && JSON.stringify(images.before) !== JSON.stringify(images.after)) {
      const { rows: gallery } = await tx.execute({
        sql: 'SELECT * FROM productImages WHERE productId = ? ORDER BY position', args: [id]
      })
      const existing = JSON.stringify(gallery.map(row => row.id))
      if (existing === JSON.stringify(images.after)) {
        // Retrying a confirmed upload must use the same content.
        if (stored.some(image => !gallery.some(row => row.id === image.id && row.sha256 === image.sha256))) conflict()
      } else {
        if (existing !== JSON.stringify(images.before)) conflict()
        for (const row of gallery) {
          if (!images.after.includes(String(row.id))) statements.push({
            sql: 'DELETE FROM productImages WHERE id = ? AND productId = ?', args: [row.id!, id]
          })
        }
        // Move retained rows out of the final position range so reordering
        // never violates UNIQUE(productId, position).
        const offset = Math.max(MAX_PRODUCT_IMAGES, ...gallery.map(row => Number(row.position))) + 1
        statements.push({
          sql: 'UPDATE productImages SET position = position + ? WHERE productId = ?', args: [offset, id]
        })
        for (const [position, imageId] of images.after.entries()) {
          const image = stored.find(item => item.id === imageId)
          if (image) statements.push({
            sql: `INSERT INTO productImages(id, productId, objectKey, contentType, byteSize, sha256, position)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`,
            args: [image.id, id, image.objectKey, image.contentType, image.byteSize, image.sha256, position]
          })
          else statements.push({
            sql: 'UPDATE productImages SET position = ? WHERE id = ? AND productId = ?', args: [position, imageId, id]
          })
        }
      }
    }
    if (statements.length) await tx.batch(statements)
    await tx.commit()
    if (statements.length) notifySyncCommit()
  } finally {
    if (!tx.closed) await tx.rollback()
    tx.close()
  }
}
