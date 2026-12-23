import { changePackages } from '@/packages/inventory'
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

  const result = await db.execute('SELECT id FROM products WHERE id NOT IN (SELECT productId FROM packageLinks UNION SELECT boxId FROM packageLinks) LIMIT 1')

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

describe('Cajas como productos independientes', () => {
  let box: string
  async function setup (policy: 'auto' | 'inherit' | 'manual' = 'inherit') {
    box = crypto.randomUUID()
    await db.execute({ sql: `INSERT INTO products(id,title,costPrice,costCurrency,salePrice,saleCurrency,stock)
      VALUES(?,'BULK test',100,'UYU',1000,'UYU',2)`, args: [box] })
    await db.execute({ sql: 'UPDATE products SET stock=6 WHERE id=?', args: [productId] })
    await changePackages(productId,{ action:'configure', boxId:box, size:25, policy, revision:0 })
  }
  afterEach(async () => {
    await db.execute({ sql:'DELETE FROM packageLinks WHERE productId=?',args:[productId] })
  })
  async function balances () {
    const result = await db.execute({ sql:'SELECT u.stock AS units,b.stock AS boxes FROM products u,products b WHERE u.id=? AND b.id=?',args:[productId,box] })
    return result.rows[0]
  }
  test('Abre una sola vez al reintentar',async () => {
    await setup()
    const key = crypto.randomUUID()
    await createSale(createPayload(4,4),key)
    await createSale(createPayload(4,4),key)
    expect(await balances()).toMatchObject({ units:23,boxes:1 })
  })
  test('Respeta la preferencia manual y acepta saldo negativo',async () => {
    await setup()
    await createSale({...createPayload(8),autoOpenBoxes:false},crypto.randomUUID())
    expect(await balances()).toMatchObject({ units:-2,boxes:2 })
  })
  test('Reserva primero la caja vendida y permite faltantes',async () => {
    await setup('auto')
    const sale = createPayload(60,1)
    sale.details[1]!.productId = box
    await createSale({...sale,autoOpenBoxes:false},crypto.randomUUID())
    expect(await balances()).toMatchObject({ units:-29,boxes:0 })
  })
  test('Venta directa de más cajas que las disponibles',async () => {
    await setup()
    const sale = createPayload(3)
    sale.details[0]!.productId = box
    await createSale(sale,crypto.randomUUID())
    expect(await balances()).toMatchObject({ units:6,boxes:-1 })
  })
  test('Apertura manual y revisión',async () => {
    await setup()
    const change = { action:'open',count:1,revision:1 } as const
    await changePackages(productId,change)
    await expect(changePackages(productId,change)).rejects.toThrow()
    expect(await balances()).toMatchObject({ units:31,boxes:1 })
  })
  test('Revierte ambas existencias si falla el registro',async () => {
    await setup()
    await db.execute("CREATE TRIGGER test_fail_movement BEFORE INSERT ON packageMovements BEGIN SELECT RAISE(ABORT, 'fallo'); END")
    await expect(createSale(createPayload(60), crypto.randomUUID())).rejects.toThrow()
    expect(await balances()).toMatchObject({ units:6,boxes:2 })
  })
})
