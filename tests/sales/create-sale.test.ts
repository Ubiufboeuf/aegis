import { beforeAll, beforeEach, afterEach, afterAll, describe, expect, test } from 'bun:test'

import { connectToDB, db } from '@/config/db'
import { createSaleByPayload as createSale } from '@/services/salesService'
import type { SalePayload } from '@/types/salesTypes'

let productId: string

beforeAll(async () => {
  if (process.env.DB !== 'local') {
    throw new Error('Estas pruebas requieren una BD local')
  }

  await connectToDB()

  const result = await db.execute('SELECT id FROM products LIMIT 1')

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
  await db.execute('DROP TRIGGER IF EXISTS test_fail_movement')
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
        (SELECT COUNT(*) FROM stockMovements) AS movements,
        (SELECT stock FROM products WHERE id = ?) AS stock
    `,
    args: [productId]
  })

  return {
    sales: Number(result.rows[0]?.sales),
    details: Number(result.rows[0]?.details),
    payments: Number(result.rows[0]?.payments),
    movements: Number(result.rows[0]?.movements),
    stock: Number(result.rows[0]?.stock)
  }
}

function createSaleByPayload (payload: SalePayload, requestId = crypto.randomUUID()) {
  return createSale(payload, requestId)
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
      movements: before.movements + 1,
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
      movements: before.movements + 1,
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

  test('Registra correctamente el movimiento de stock', async () => {
    await createSaleByPayload(createPayload(2.5, 1.25))

    const result = await db.execute({
      sql: `
        SELECT
          sm.quantityDelta,
          sm.stockBefore,
          sm.stockAfter,
          sm.type,
          s.id AS saleId
        FROM stockMovements sm
        INNER JOIN sales s ON s.id = sm.saleId
        WHERE sm.productId = ?
        ORDER BY sm.rowid DESC
        LIMIT 1
      `,
      args: [productId]
    })

    const movement = result.rows[0]

    expect(movement?.type).toBe('SALE')
    expect(movement?.quantityDelta).toBe(-3.75)
    expect(movement?.stockBefore).toBe(10)
    expect(movement?.stockAfter).toBe(6.25)
    expect(movement?.saleId).toBeTruthy()
  })

  test('Revierte si falla el movimiento de stock', async () => {
    await db.execute(`
      CREATE TRIGGER test_fail_movement
      BEFORE INSERT ON stockMovements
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

describe('Idempotencia de ventas', () => {
  test('Repetir una operación devuelve la misma venta', async () => {
    const requestId = crypto.randomUUID()
    const payload = createPayload(2)

    const first = await createSaleByPayload(payload, requestId)
    const before = await getState()

    const second = await createSaleByPayload(payload, requestId)

    expect(first.saleId).toBeTruthy()
    expect(second).toEqual(first)
    expect(await getState()).toEqual(before)
  })

  test('Rechaza una clave reutilizada con otros datos', async () => {
    const requestId = crypto.randomUUID()

    await createSaleByPayload(createPayload(2), requestId)

    const before = await getState()

    await expect(
      createSaleByPayload(createPayload(3), requestId)
    ).rejects.toMatchObject({
      statusCode: 409
    })

    expect(await getState()).toEqual(before)
  })

  test('Permite ventas idénticas con claves distintas', async () => {
    const before = await getState()

    const first = await createSaleByPayload(createPayload(2))
    const second = await createSaleByPayload(createPayload(2))

    expect(first.saleId).not.toBe(second.saleId)

    expect(await getState()).toEqual({
      sales: before.sales + 2,
      details: before.details + 2,
      payments: before.payments + 2,
      movements: before.movements + 2,
      stock: 6
    })
  })

  test('Permite reintentar una operación revertida', async () => {
    const requestId = crypto.randomUUID()
    const payload = createPayload(2)
    const before = await getState()

    await db.execute(`
      CREATE TRIGGER test_fail_detail
      BEFORE INSERT ON saleDetails
      BEGIN
        SELECT RAISE(ABORT, 'Error de prueba');
      END
    `)

    await expect(
      createSaleByPayload(payload, requestId)
    ).rejects.toThrow()

    expect(await getState()).toEqual(before)

    await db.execute('DROP TRIGGER test_fail_detail')

    const result = await createSaleByPayload(payload, requestId)

    expect(result.success).toBe(true)

    expect(await getState()).toEqual({
      sales: before.sales + 1,
      details: before.details + 1,
      payments: before.payments + 1,
      movements: before.movements + 1,
      stock: 8
    })
  })

  test('Ignora diferencias en snapshots al reintentar', async () => {
    const requestId = crypto.randomUUID()

    const first = await createSaleByPayload(
      createPayload(2),
      requestId
    )

    const before = await getState()
    const payload = createPayload(2)
    const detail = payload.details[0]

    if (!detail) throw new Error('El payload no contiene detalles')

    detail.snapshot = JSON.stringify({
      stock: 999,
      title: 'Snapshot diferente'
    })

    const second = await createSaleByPayload(payload, requestId)

    expect(second).toEqual(first)
    expect(await getState()).toEqual(before)
  })
})
