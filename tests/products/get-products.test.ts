import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { getProduct, getProductByCode, getProducts } from '../helpers/products'
import { ProductSchema } from '@/schemas/productsSchemas'
import { createClient, type Client } from '@libsql/client'

describe('GET /products', () => {
  describe('Listar productos (Paginación)', () => {
    test('Obtiene el primer producto de la lista', async () => {
      const { products } = await getProducts()
      const productValidation = ProductSchema.safeParse(products[0])
      expect(productValidation.success).toBe(true)
    })

    test('Respeta el límite de elementos solicitado', async () => {
      const { products } = await getProducts({ limit: 5 })
      expect(products.length).toBeLessThanOrEqual(5)
      
      const allCorrect = products.every((p) => ProductSchema.safeParse(p).success)
      expect(allCorrect).toBe(true)
    })

    test('Paginación avanza correctamente usando el cursor', async () => {
      const { products } = await getProducts({ limit: 2 })
      const { nextCursor } = await getProducts()
      const { products: products2 } = await getProducts({ cursor: nextCursor })

      const p1 = products[1]
      const p2 = products2[0]

      expect(p2).toEqual(p1)
    })
  })

  describe('Buscar por filtros (Código / ID)', () => {
    let db: Client | undefined

    const ids = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID()
    ] as const

    const uniqueCode = `TEST-${crypto.randomUUID()}`
    const sharedCode = `TEST-${crypto.randomUUID()}`

    beforeAll(async () => {
      if (process.env.DB !== 'local' || !process.env.LOCAL_DATABASE_URL) {
        throw new Error('Estas pruebas requieren una BD local')
      }

      db = createClient({
        url: process.env.LOCAL_DATABASE_URL
      })

      await db.batch(ids.flatMap((id, index) => [
        {
          sql: `
            INSERT INTO products (
              id, title, costPrice, costCurrency,
              salePrice, saleCurrency, stock
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `,
          args: [
            id,
            `Producto de prueba ${index + 1}`,
            1000, 'UYU', 1500, 'UYU', 10
          ]
        },
        {
          sql: `
            INSERT INTO productCodes (
              id, productId, code, type, isMain
            ) VALUES (?, ?, ?, ?, ?)
          `,
          args: [
            crypto.randomUUID(),
            id,
            index === 0 ? uniqueCode : sharedCode,
            'BARCODE_INTERNAL',
            1
          ]
        }
      ]), 'write')
    })

    afterAll(async () => {
      if (!db) return

      try {
        await db.batch([
          {
            sql: `
              DELETE FROM productCodes
              WHERE productId IN (?, ?, ?)
            `,
            args: [...ids]
          },
          {
            sql: `
              DELETE FROM products
              WHERE id IN (?, ?, ?)
            `,
            args: [...ids]
          }
        ], 'write')
      } finally {
        db.close()
      }
    })

    test('Obtiene un producto único por su código', async () => {
      const products = await getProductByCode(uniqueCode)

      expect(products).toHaveLength(1)
      expect(products[0].id).toBe(ids[0])
      expect(ProductSchema.safeParse(products[0]).success).toBe(true)
    })

    test('Obtiene múltiples productos que comparten el mismo código', async () => {
      const products = await getProductByCode(sharedCode)

      expect(products).toHaveLength(2)

      expect(products.map((p) => p.id).sort()).toEqual(
        ids.slice(1).sort()
      )

      expect(products.every(
        (p) => ProductSchema.safeParse(p).success
      )).toBe(true)
    })

    test('Obtiene un producto específico por su ID', async () => {
      const product = ProductSchema.parse(await getProduct(ids[0]))

      expect(product.id).toBe(ids[0])
      expect(product.title).toBe('Producto de prueba 1')
    })
  })

  describe('Validación de parámetros (Límites inválidos)', () => {
    test('Maneja límites en cero o negativos', async () => {
      let fail1 = false
      try {
        await getProducts({ limit: 0 })
      } catch {
        fail1 = true
      }

      expect(fail1).toBe(true)
      
      let fail2 = false
      try {
        await getProducts({ limit: -1 })
      } catch {
        fail2 = true
      }

      expect(fail2).toBe(true)
    })
    
    // test('Rechaza caracteres no numéricos', async () => {})
    // test('Rechaza valores decimales, infinitos o NaN', async () => {})
  })
})

// cursores inválidos
