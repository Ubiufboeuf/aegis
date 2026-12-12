/* eslint-disable no-useless-assignment */
import { db } from '@/config/db'
import type { CreateProduct, CreateProductResult, GetProductRequestQuery, GetProductsRequestQuery, Product, ProductCode, ProductCodesServiceResult, ProductEvent, ProductInclude, ProductIncludeOption, ProductQueryOptions, ProductsQueryOptions, ProductsServiceResult, ProductWithCodes, ProductWithEvents, StrictCreateProduct } from '@/types/productsTypes'
import type { Client, InArgs, InStatement, Row, Transaction } from '@libsql/client'
import { createCursor, createPagination, getVisibleRows } from './cursorService'
import { ProductsRowSchema } from '@/schemas/dbSchemas'
import { ProductCodeSchema, ProductSchema } from '@/schemas/productsSchemas'
import { validateStrictProductCreation } from '@/validations/productsValidations'
import { getProductFieldIssues } from '@/errors/productErrors'
import { ZodError } from 'zod'
import { INITIAL_EVENT_VALUE, PRODUCT_EVENTS, PRODUCT_INCLUDE } from '@/lib/constants/productsConstants'
import { Temporal } from 'temporal-polyfill'
import { getErrorsDetails } from '@/errors'
import type { DatabaseStatements } from '@/types/connectionTypes'
import { HttpError } from '@/errors/HttpError'
import { toEnableAll } from '@/utils/objects'
import { indexCodes, indexEvents } from '@/lib/indexArray'
import { normalizeCodeRow, normalizeEventRow } from '@/lib/normalizers'
import type { Pagination } from '@/types/cursorTypes'
import { addListFilter, addPriceFilter } from '@/lib/sqlFilters'

export function getProductsQueryOptions (query: GetProductsRequestQuery): ProductsQueryOptions {
  const pagination = createPagination(query)
  if (!pagination.success) {
    throw new HttpError(pagination.error, null, 400)
  }

  const { code, since } = query

  const include = getProductIncludeOptions(query)

  const queryOptions: ProductsQueryOptions = {
    limit: pagination.limit,
    cursor: pagination.cursor,
    code,
    since,
    include
  }
  
  return queryOptions
}

export function getProductIncludeOptions (query: GetProductsRequestQuery | GetProductRequestQuery): ProductInclude {
  const include = { ...PRODUCT_INCLUDE }
  if (!query.include) return include
  
  const items = query.include.split(',')

  if (items.includes('all')) {
    return toEnableAll(include) as ProductInclude
  }

  for (const item of items) {
    if (!item) continue
    const value = item.trim()

    if (!(value in include)) continue
    include[value as ProductIncludeOption] = true
  }

  return include
}

function getProductsStatements (options: ProductsQueryOptions): DatabaseStatements {
  const { cursor, limit, include, code, filters } = options

  const joins: string[] = []
  const conditions: string[] = []
  const productsArgs: InArgs = []

  const lastId = cursor?.lastId ?? null
  if (lastId) {
    conditions.push('p.id > ?')
    productsArgs.push(lastId)
  }

  if (code) {
    joins.push('productCodes pc ON pc.productId = p.id')
    conditions.push('pc.code = ?')
    productsArgs.push(code)
  }

  if (filters) {
    addPriceFilter('p.costPrice', 'p.costCurrency',  filters.costPrice, conditions, productsArgs)
    addPriceFilter('p.salePrice', 'p.saleCurrency', filters.salePrice, conditions, productsArgs)
    addListFilter('p.costCurrency', filters.costCurrencies, conditions, productsArgs)
    addListFilter('p.saleCurrency', filters.saleCurrencies, conditions, productsArgs)
    addListFilter('p.category', filters.categories, conditions, productsArgs)
    addListFilter('p.brand', filters.brands, conditions, productsArgs)

    if (filters.stock?.min !== undefined) {
      conditions.push('p.stock >= ?')
      productsArgs.push(filters.stock.min)
    }

    if (filters.stock?.max !== undefined) {
      conditions.push('p.stock <= ?')
      productsArgs.push(filters.stock.max)
    }
  }

  const whereClause = conditions.length > 0
    ? `WHERE ${conditions.join(' AND ')}`
    : ''

  const joinTables = joins.length > 0
    ? `INNER JOIN ${joins.join(' AND ')}`
    : ''

  const productsQuery = `
    SELECT p.* FROM products p
    ${joinTables}
    ${whereClause}
    ORDER BY p.id ASC
    LIMIT ?
  `

  productsArgs.push(limit)

  const codesQuery = `
    SELECT pc.*, pc.id AS codeId FROM productCodes pc
    WHERE productId IN (SELECT id FROM (${productsQuery}))
  `

  const eventsQuery = `
    SELECT pe.*, pe.id AS eventId FROM productEvents pe
    WHERE productId IN (SELECT id FROM (${productsQuery}))
  `
  
  const stmts: DatabaseStatements = [{ sql: productsQuery, args: productsArgs }]

  if (include.codes) stmts.push({ sql: codesQuery, args: productsArgs })
  if (include.events) stmts.push({ sql: eventsQuery, args: productsArgs })

  return stmts
}

export async function getProductsService ({ cursor, limit, include, ...rest }: ProductsQueryOptions): Promise<ProductsServiceResult> {
  const stmts = getProductsStatements({ cursor, limit: limit + 1, include, ...rest })
  const batchResult = await db.batch(stmts)

  let resultIdx = 0
  const productsResult = batchResult[resultIdx++]
  const codesResult = include.codes ? batchResult[resultIdx++] : null
  const eventsResult = include.events ? batchResult[resultIdx++] : null

  const { visibleRows: productsRows, hasMore } = getVisibleRows(productsResult?.rows, limit)

  if (productsRows.length === 0) {
    return { nextCursor: null, products: [] }
  }
  
  const codesRows = codesResult?.rows ?? []
  const eventsRows = eventsResult?.rows ?? []
  
  const indexedCodes = indexCodes(codesRows)
  const indexedEvents = indexEvents(eventsRows)

  const products: Product[] = []
  
  for (const productRow of productsRows) {
    const productValidation = ProductSchema.safeParse(productRow)
    if (!productValidation.success) continue

    const product = productValidation.data

    if (include.codes) {
      const codes = indexedCodes.get(product.id) ?? []

      ;(product as ProductWithCodes).codes = codes
    }

    if (include.events) {
      const events = indexedEvents.get(product.id) ?? []

      ;(product as ProductWithEvents).events = events
    }
    
    products.push(product)
  }
  
  const nextCursor = hasMore
    ? createCursor(products.at(-1)?.id)
    : null
  
  return {
    products,
    nextCursor
  }
}

function getProductStatements (options: ProductQueryOptions): DatabaseStatements {
  const { id, include } = options

  const productQuery = `
    SELECT * FROM products
    WHERE id = ?
  `

  const codesQuery = `
    SELECT pc.*, pc.id AS codeId FROM productCodes pc
    WHERE productId IN (SELECT id FROM (${productQuery}))
  `
  
  const eventsQuery = `
    SELECT pe.*, pe.id AS eventId FROM productEvents pe
    WHERE productId IN (SELECT id FROM (${productQuery}))
  `

  const stmts: DatabaseStatements = [{ sql: productQuery, args: [id] }]

  if (include.codes) stmts.push({ sql: codesQuery, args: [id] })
  if (include.events) stmts.push({ sql: eventsQuery, args: [id] })
  
  return stmts
}

export async function getProductById ({ id, include, ...rest }: ProductQueryOptions, connection: Client | Transaction = db): Promise<Product | undefined> {
  const stmts = getProductStatements({ id, include, ...rest })
  const batchResult = await connection.batch(stmts)

  let resultIdx = 0
  const productResult = batchResult[resultIdx++]
  const codesResult = include.codes ? batchResult[resultIdx++] : null
  const eventsResult = include.events ? batchResult[resultIdx++] : null

  const productRow = productResult?.rows[0]
  const codesRows = codesResult?.rows ?? []
  const eventsRows = eventsResult?.rows ?? []

  const productValidation = ProductSchema.safeParse(productRow)
  if (!productValidation.success) return

  const product = productValidation.data
  
  if (include.codes) {
    const codes: ProductCode[] = []
    
    for (const codeRow of codesRows) {
      const code = normalizeCodeRow(codeRow, 'high')
      if (!code) continue
      codes.push(code)
    }
    
    ;(product as ProductWithCodes).codes = codes
  }

  if (include.events) {
    const events: ProductEvent[] = []
    
    for (const eventRow of eventsRows) {
      const event = normalizeEventRow(eventRow, 'high')
      if (!event) continue
      events.push(event)
    }
    
    ;(product as ProductWithEvents).events = events
  }

  return product
}

export async function getProductsResolvingCodes (codes: string[]): Promise<Product[]> {
  const placeholders = codes.map(() => '?').join(', ')

  const productsQuery = `
    SELECT p.*, pc.id AS codeId, pc.* FROM products p
    INNER JOIN productCodes pc ON p.id = pc.productId
    WHERE p.id IN (
      SELECT DISTINCT productId FROM productCodes WHERE code IN (${placeholders})
    )
  `

  const productsResult = await db.execute({ sql: productsQuery, args: codes })
  const productsRows = productsResult?.rows ?? []

  const productsMap = new Map<string, { prodRow: Row, codes: ProductCode[] }>()

  for (const row of productsRows) {
    const prodId = row.productId as string
    
    const codeValidation = ProductCodeSchema.safeParse(row)
    if (!codeValidation.success) continue
    const validCode = codeValidation.data
    validCode.id = row.codeId as string

    if (!productsMap.has(prodId)) {
      productsMap.set(prodId, { prodRow: row, codes: [] })
    }
    
    productsMap.get(prodId)?.codes.push(validCode)
  }

  const products: Product[] = []
  for (const [, item] of productsMap) {
    const product = formProductWithCodes(item.prodRow, item.codes)
    if (product) {
      products.push(product)
    }
  }

  return products
}

function formProductWithCodes (row: Row, rows: (Row | ProductCode)[]) {
  const productValidation = ProductsRowSchema.safeParse(row)
  if (!productValidation.success) return

  const product = productValidation.data

  const codes: ProductCode[] = []
  
  for (const code of rows) {
    const codeValidation = ProductCodeSchema.safeParse(code)
    if (!codeValidation.success || codeValidation.data.productId !== product.id) continue

    codes.push(codeValidation.data)
  }

  return {
    ...product,
    codes
  }
}

export async function createProductService (createProduct: CreateProduct): Promise<CreateProductResult> {
  const strictCreateProductValidation = validateStrictProductCreation(createProduct)

  if (!strictCreateProductValidation.success) {
    const { error, userFriendlyError } = strictCreateProductValidation
    console.error(error)

    let errorMessage = 'Error desconocido'
    let status = 500
    
    if (userFriendlyError instanceof ZodError) {
      const inputFields = createProduct
      const missingFields = getProductFieldIssues({ error: userFriendlyError, inputFields })
      errorMessage = `Faltan datos para crear el producto: ${missingFields}`
      status = 400
    } else if (typeof userFriendlyError === 'string') {
      errorMessage = userFriendlyError
      status = strictCreateProductValidation.status ?? status
    }
    
    return {
      success: false,
      error: errorMessage,
      status
    }
  }

  const product = strictCreateProductValidation.data

  try {
    await createNewProduct(product)
  } catch (err) {
    console.error(err)
    const errorDetails = getErrorsDetails(err)
    
    if ('code' in errorDetails && errorDetails.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || errorDetails.message?.includes('UNIQUE')) {
      return {
        success: false,
        error: 'El producto ya existe',
        status: 409
      }
    }

    return {
      success: false,
      error: 'Error creando el producto',
      status: 500
    }
  }
  
  return {
    success: true,
    product
  }
}

async function createNewProduct (product: StrictCreateProduct): Promise<void> {
  const now = Temporal.Now.instant().toString()
  
  const productArgs: InArgs = [
    product.id,
    product.title,
    product.subtitle ?? '',
    product.provider ?? '',
    product.brand ?? '',
    product.category ?? '',
    product.costPrice,
    product.costCurrency,
    product.salePrice,
    product.saleCurrency,
    product.stock ?? 0
  ]
  const eventArgs: InArgs = [
    crypto.randomUUID(),
    product.id,
    PRODUCT_EVENTS.CREATED_AT,
    INITIAL_EVENT_VALUE,
    now,
    now
  ]

  const productPlaceholders = productArgs.map(() => '?').join(', ')
  const eventPlaceholders = eventArgs.map(() => '?').join(', ')

  const stmts: InStatement[] = [
    { sql: `INSERT INTO products (id, title, subtitle, provider, brand, category, costPrice, costCurrency, salePrice, saleCurrency, stock)
            VALUES (${productPlaceholders})`,
      args: productArgs },
    { sql: `INSERT INTO productEvents (id, productId, eventType, previousValue, newValue, createdAt)
            VALUES (${eventPlaceholders})`,
      args: eventArgs }
  ]

  const { codes = [] } = product
  if (codes.length > 0) {
    const args: InArgs = []
    const placeholders: string[] = []

    for (const { code, productId, type, isMain } of codes) {
      args.push(crypto.randomUUID(), productId, code, type, isMain ? '1' : '0')
      placeholders.push('(?, ?, ?, ?, ?)')
    }
    
    stmts.push({
      sql: `INSERT INTO productCodes (id, productId, code, type, isMain)
            VALUES ${placeholders.join(', ')}`,
      args: args
    })
  }

  await db.batch(stmts, 'write')
}

export async function getProductCodesService (id: string, query: GetProductRequestQuery): Promise<ProductCodesServiceResult> {
  const { cursor, limit } = query
  const pagination = createPagination({ cursor,  limit })

  if (!pagination.success) {
    throw new HttpError(pagination.error, null, 400)
  }

  const { codes, nextCursor } = await getProductCodes(id, pagination)
  
  return {
    codes,
    nextCursor
  }
}

function getProductCodesStatements (id: string, pagination: Pagination): InStatement {
  const { cursor, limit } = pagination

  const conditions: string[] = ['pc.productId = ?']
  const args: InArgs = [id]

  const lastId = cursor?.lastId ?? null
  if (lastId) {
    conditions.push('pc.id > ?')
    args.push(lastId)
  }
  
  const whereClause = conditions.length > 0
    ? `WHERE ${conditions.join(' AND ')}`
    : ''
  
  const codesQuery = `
    SELECT pc.* FROM productCodes pc
    ${whereClause}
    ORDER BY pc.id ASC
    LIMIT ?
  `

  args.push(limit)

  return {
    sql: codesQuery,
    args
  }
}

export async function getProductCodes (id: string, pagination: Pagination) {
  const stmt = getProductCodesStatements(id, pagination)
  const result = await db.execute(stmt)

  const { rows } = result
  const { visibleRows: codesRows, hasMore } = getVisibleRows(rows, pagination.limit)
  
  if (codesRows.length === 0) {
    return { nextCursor: null, codes: [] }
  }

  const codes: ProductCode[] = []

  for (const row of codesRows) {
    const validation = ProductCodeSchema.safeParse(row)
    if (!validation.success) continue

    codes.push(validation.data)
  }

  const nextCursor = hasMore
    ? createCursor(codes.at(-1)?.id)
    : null
  
  return {
    codes,
    nextCursor
  }
}
