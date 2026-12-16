import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { connectToDB, db } from '@/config/db'
import { createProductService } from '@/services/productsService'

function createPayload () {
  return {
    id: crypto.randomUUID(),
    title: 'Producto de prueba',
    costPrice: 1000,
    costCurrency: 'UYU',
    salePrice: 1500,
    saleCurrency: 'UYU',
    stock: 10,
    codes: [{
      code: `TEST-${crypto.randomUUID()}`,
      type: 'BARCODE_INTERNAL',
      isMain: true
    }]
  }
}

let payload: ReturnType<typeof createPayload>

beforeAll(async () => {
  if (process.env.DB !== 'local') {
    throw new Error('Estas pruebas requieren una BD local')
  }

  await connectToDB()
})

beforeEach(() => {
  payload = createPayload()
})

afterEach(async () => {
  await db.execute('DROP TRIGGER IF EXISTS test_fail_product_code')

  await db.batch([
    {
      sql: 'DELETE FROM productCodes WHERE productId = ?',
      args: [payload.id]
    },
    {
      sql: 'DELETE FROM productEvents WHERE productId = ?',
      args: [payload.id]
    },
    {
      sql: 'DELETE FROM products WHERE id = ?',
      args: [payload.id]
    }
  ], 'write')
})

afterAll(() => {
  db?.close()
})

async function getState () {
  const result = await db.execute({
    sql: `
      SELECT
        (SELECT COUNT(*) FROM products WHERE id = ?) AS products,
        (SELECT COUNT(*) FROM productCodes WHERE productId = ?) AS codes,
        (SELECT COUNT(*) FROM productEvents WHERE productId = ?) AS events,
        (SELECT stock FROM products WHERE id = ?) AS stock
    `,
    args: Array(4).fill(payload.id)
  })

  const row = result.rows[0]!

  return {
    products: Number(row.products),
    codes: Number(row.codes),
    events: Number(row.events),
    stock: row.stock === null ? null : Number(row.stock)
  }
}

describe('Idempotencia de productos', () => {
  test('Crea el producto, sus códigos y su evento', async () => {
    const result = await createProductService(payload)

    expect(result.success).toBe(true)

    expect(await getState()).toEqual({
      products: 1,
      codes: 1,
      events: 1,
      stock: 10
    })
  })

  test('Repetir una operación no duplica registros', async () => {
    const first = await createProductService(payload)
    const before = await getState()

    const second = await createProductService(payload)

    expect(first.success).toBe(true)
    expect(second).toEqual(first)
    expect(await getState()).toEqual(before)
  })

  test('Rechaza un ID reutilizado con otros datos', async () => {
    const first = await createProductService(payload)
    expect(first.success).toBe(true)

    const before = await getState()

    const result = await createProductService({
      ...payload,
      salePrice: 2000
    })

    expect(result).toMatchObject({
      success: false,
      status: 409
    })

    expect(await getState()).toEqual(before)
  })

  test('Permite reintentar después de modificar el stock', async () => {
    const first = await createProductService(payload)
    expect(first.success).toBe(true)

    await db.execute({
      sql: 'UPDATE products SET stock = ? WHERE id = ?',
      args: [5, payload.id]
    })

    const before = await getState()
    const second = await createProductService(payload)

    expect(second).toEqual(first)
    expect(await getState()).toEqual(before)
    expect(before.stock).toBe(5)
  })

  test('Acepta diferencias de texto normalizables', async () => {
    const first = await createProductService(payload)
    expect(first.success).toBe(true)

    const before = await getState()

    const second = await createProductService({
      ...payload,
      title: ` ${payload.title} `
    })

    expect(second).toEqual(first)
    expect(await getState()).toEqual(before)
  })

  test('Gestiona dos solicitudes simultáneas idénticas', async () => {
    const [first, second] = await Promise.all([
      createProductService(payload),
      createProductService(payload)
    ])

    expect(first.success).toBe(true)
    expect(second).toEqual(first)

    expect(await getState()).toEqual({
      products: 1,
      codes: 1,
      events: 1,
      stock: 10
    })
  })
})

describe('Atomicidad de productos', () => {
  test('Revierte una operación fallida y permite reintentar', async () => {
    await db.execute(`
      CREATE TRIGGER test_fail_product_code
      BEFORE INSERT ON productCodes
      WHEN NEW.productId = '${payload.id}'
      BEGIN
        SELECT RAISE(ABORT, 'Error de prueba');
      END
    `)

    const before = await getState()
    const first = await createProductService(payload)

    expect(first).toMatchObject({
      success: false,
      status: 500
    })

    expect(await getState()).toEqual(before)

    await db.execute('DROP TRIGGER test_fail_product_code')

    const second = await createProductService(payload)

    expect(second.success).toBe(true)

    expect(await getState()).toEqual({
      products: 1,
      codes: 1,
      events: 1,
      stock: 10
    })
  })
})
