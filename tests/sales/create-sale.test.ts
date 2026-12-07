import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  describe,
  expect,
  test
} from 'bun:test'

import { connectToDB, db } from '@/config/db'
import { createSaleByPayload } from '@/services/salesService'
import type { SalePayload } from '@/types/salesTypes'

let productId: string

beforeAll(async () => {
  if (process.env.DB !== 'local') {
    throw new Error('Estas pruebas requieren una BD local')
  }

  await connectToDB()

  const result = await db.execute(
    'SELECT id FROM products LIMIT 1'
  )

  productId = String(result.rows[0]?.id)
})

beforeEach(async () => {
  await db.execute({
    sql: 'UPDATE products SET stock = 10 WHERE id = ?',
    args: [productId]
  })
})

afterEach(async () => {
  await db.execute('DROP TRIGGER IF EXISTS test_ignore_stock')
  await db.execute('DROP TRIGGER IF EXISTS test_fail_detail')
})

afterAll(() => {
  db?.close()
})

function createPayload (...quantities: number[]): SalePayload {
  const total = Math.round(
    quantities.reduce((sum, q) => sum + q, 0) * 1000
  )

  return {
    documentType: 'RECEIPT',
    saleType: 'IMMEDIATE',
    currency: 'UYU',
    exchangeRate: 1,

    userId: null,
    cashierId: 'test',
    clientId: null,

    subtotal: total,
    totalDiscount: 0,
    generalDiscount: 0,
    generalDiscountType: '%',
    generalDiscountAmount: 0,
    taxableNet: 0,
    exemptNet: total,
    ivaAmount: 0,
    total,

    details: quantities.map((quantity) => ({
      productId,
      quantity,
      unitPriceAtMoment: 1000,
      ivaRate: 0,
      discount: 0,
      discountType: '%',
      currency: 'UYU',
      snapshot: '{}'
    })),

    payments: [{
      currency: 'UYU',
      amountPaid: total,
      paymentMethod: 'CASH',
      exchangeRate: 1
    }]
  }
}

async function getState () {
  const result = await db.execute({
    sql: `
      SELECT
        (SELECT COUNT(*) FROM sales) AS sales,
        (SELECT COUNT(*) FROM saleDetails) AS details,
        (SELECT COUNT(*) FROM salePayments) AS payments,
        (SELECT stock FROM products WHERE id = ?) AS stock
    `,
    args: [productId]
  })

  return {
    sales: Number(result.rows[0]?.sales),
    details: Number(result.rows[0]?.details),
    payments: Number(result.rows[0]?.payments),
    stock: Number(result.rows[0]?.stock)
  }
}

describe('Atomicidad de ventas', () => {
  test('Registra una venta correctamente', async () => {
    const before = await getState()

    const result = await createSaleByPayload(createPayload(2))

    expect(result.success).toBe(true)

    expect(await getState()).toEqual({
      sales: before.sales + 1,
      details: before.details + 1,
      payments: before.payments + 1,
      stock: 8
    })
  })

  test('Acumula cantidades del mismo producto', async () => {
    const before = await getState()

    const result = await createSaleByPayload(
      createPayload(2.5, 1.25)
    )

    expect(result.success).toBe(true)

    expect(await getState()).toEqual({
      sales: before.sales + 1,
      details: before.details + 2,
      payments: before.payments + 1,
      stock: 6.25
    })
  })

  test('Permite stock negativo', async () => {
    const result = await createSaleByPayload(
      createPayload(15)
    )

    expect(result.success).toBe(true)
    expect((await getState()).stock).toBe(-5)
  })

  test('Revierte si no se actualiza el stock', async () => {
    await db.execute(`
      CREATE TRIGGER test_ignore_stock
      BEFORE UPDATE OF stock ON products
      BEGIN
        SELECT RAISE(IGNORE);
      END
    `)

    const before = await getState()

    await expect(
      createSaleByPayload(createPayload(2))
    ).rejects.toThrow()

    expect(await getState()).toEqual(before)
  })

  test('Revierte si falla la inserción de detalles', async () => {
    await db.execute(`
      CREATE TRIGGER test_fail_detail
      BEFORE INSERT ON saleDetails
      BEGIN
        SELECT RAISE(ABORT, 'Error de prueba');
      END
    `)

    const before = await getState()

    await expect(
      createSaleByPayload(createPayload(2))
    ).rejects.toThrow()

    expect(await getState()).toEqual(before)
  })
})
