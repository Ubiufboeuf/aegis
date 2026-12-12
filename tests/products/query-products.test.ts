import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createClient } from '@libsql/client'
import type { Client } from '@libsql/client'
import type { ProductsQuery } from '@/types/productsTypes'
import { queryProducts } from '../helpers/products'

describe('QUERY /products', () => {
  let db: Client | undefined

  const code = `TEST-${crypto.randomUUID()}`
  const brand = `Brand-${crypto.randomUUID()}`
  const category = `Category-${crypto.randomUUID()}`

  const ids = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID()
  ] as const

  const fixtures = [
    [ids[0], 'Producto A', 50, 'USD', 4046, 'UYU', -2, brand, category],
    [ids[1], 'Producto B', 50, 'EUR', 100, 'USD', 0, brand, category],
    [ids[2], 'Producto C', 2000, 'UYU', 101, 'USD', 0.5, brand, ''],
    [ids[3], 'Producto D', 100, 'USD', 100, 'EUR', 10, '', category],
    [ids[4], 'Producto E', 0, 'UYU', 0, 'UYU', 5, '', '']
  ]

  beforeAll(async () => {
    if (process.env.DB !== 'local' || !process.env.LOCAL_DATABASE_URL) {
      throw new Error('Estas pruebas requieren una BD local')
    }

    db = createClient({
      url: process.env.LOCAL_DATABASE_URL
    })

    await db.batch(fixtures.flatMap((args) => [
      {
        sql: `
          INSERT INTO products (
            id, title, costPrice, costCurrency,
            salePrice, saleCurrency, stock, brand, category
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args
      },
      {
        sql: `
          INSERT INTO productCodes (
            id, productId, code, type, isMain
          ) VALUES (?, ?, ?, ?, ?)
        `,
        args: [
          crypto.randomUUID(),
          args[0]!,
          code,
          'BARCODE_INTERNAL',
          1
        ]
      }
    ]), 'write')
  })

  afterAll(async () => {
    if (!db) return

    const placeholders = ids.map(() => '?').join(', ')

    try {
      await db.batch([
        {
          sql: `DELETE FROM productCodes WHERE productId IN (${placeholders})`,
          args: [...ids]
        },
        {
          sql: `DELETE FROM products WHERE id IN (${placeholders})`,
          args: [...ids]
        }
      ], 'write')
    } finally {
      db.close()
    }
  })

  async function expectProducts (
    filters: ProductsQuery['filters'],
    expected: readonly string[]
  ) {
    const { products, nextCursor } = await queryProducts({
      code,
      limit: 50,
      filters
    })

    expect(products.map((p) => p.id).sort()).toEqual(
      [...expected].sort()
    )

    expect(nextCursor).toBeNull()
  }

  test('Consulta sin filtros adicionales', async () => {
    await expectProducts(undefined, ids)
  })

  test('Convierte precios de venta entre monedas', async () => {
    await expectProducts({
      salePrice: {
        min: 4046,
        max: 4046,
        currency: 'UYU'
      }
    }, [ids[0], ids[1]])
  })

  test('Convierte precios de compra entre monedas', async () => {
    await expectProducts({
      costPrice: {
        min: 2023,
        max: 2023,
        currency: 'UYU'
      }
    }, [ids[0]])
  })

  test('Filtra por moneda original de venta', async () => {
    await expectProducts({
      saleCurrencies: ['USD', 'EUR']
    }, [ids[1], ids[2], ids[3]])
  })

  test('Filtra por moneda original de compra', async () => {
    await expectProducts({
      costCurrencies: ['USD']
    }, [ids[0], ids[3]])
  })

  test('Combina moneda original y rango de precios', async () => {
    await expectProducts({
      saleCurrencies: ['USD'],
      salePrice: {
        min: 4046,
        max: 4046,
        currency: 'UYU'
      }
    }, [ids[1]])
  })

  test('Respeta el límite inferior con residuos subcentavo', async () => {
    await expectProducts({
      salePrice: {
        min: 4087,
        currency: 'UYU'
      }
    }, [ids[3]])
  })

  test('Respeta el límite superior con residuos subcentavo', async () => {
    await expectProducts({
      salePrice: {
        max: 4086,
        currency: 'UYU'
      }
    }, [ids[0], ids[1], ids[4]])
  })

  test('Admite un precio máximo igual a cero', async () => {
    await expectProducts({
      salePrice: {
        max: 0,
        currency: 'UYU'
      }
    }, [ids[4]])
  })

  test('Filtra stock negativo, cero y fraccionario', async () => {
    await expectProducts({
      stock: {
        min: -2,
        max: 0.5
      }
    }, [ids[0], ids[1], ids[2]])
  })

  test('Combina categorías y marcas', async () => {
    await expectProducts({
      categories: [category],
      brands: [brand]
    }, [ids[0], ids[1]])
  })

  test('Una lista vacía no selecciona ningún producto', async () => {
    await expectProducts({
      saleCurrencies: []
    }, [])
  })

  test('Rechaza rangos de precios invertidos', async () => {
    await expect(queryProducts({
      filters: {
        salePrice: {
          min: 1000,
          max: 500,
          currency: 'UYU'
        }
      }
    })).rejects.toThrow('Error HTTP 400')
  })

  test('Rechaza rangos de stock invertidos', async () => {
    await expect(queryProducts({
      filters: {
        stock: {
          min: 10,
          max: 0
        }
      }
    })).rejects.toThrow('Error HTTP 400')
  })

  test('Rechaza cursores inválidos', async () => {
    await expect(queryProducts({
      cursor: 'invalid-cursor'
    })).rejects.toThrow('Error HTTP 400')
  })

  test('Mantiene los filtros durante la paginación', async () => {
    const query: Partial<ProductsQuery> = {
      code,
      limit: 2,
      filters: {
        saleCurrencies: ['USD', 'EUR']
      }
    }

    const first = await queryProducts(query)

    expect(first.products).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()

    const second = await queryProducts({
      ...query,
      cursor: first.nextCursor
    })

    expect(second.products).toHaveLength(1)
    expect(second.nextCursor).toBeNull()

    const received = [
      ...first.products,
      ...second.products
    ].map((p) => p.id).sort()

    expect(received).toEqual(
      [ids[1], ids[2], ids[3]].sort()
    )
  })
})
