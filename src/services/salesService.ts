import { salePackageStatements } from '@/packages/inventory'
import { notifySyncCommit } from '@/sync/commits'
/* eslint-disable no-useless-assignment */
import { db } from '@/config/db'
import { SaleDetailSchema, SalePaymentSchema, SaleSchema } from '@/schemas/salesSchemas'
import type { GetSalesRequestQuery, PaymentMethod, PaymentMethods, Sale, SaleDetail, SaleFull, SaleInclude, SaleIncludeOption, SalePayload, SalePayment, SalesExtendedQueryOptions, SalesServiceResult, SaleWithDetails, SaleWithPayments } from '@/types/salesTypes'
import { createCursor, createPagination } from './cursorService'
import type { InArgs, InStatement, InValue } from '@libsql/client'
import type { CheckedDatabaseStatement, DatabaseStatements } from '@/types/connectionTypes'
import { indexArray } from '@/lib/indexArray'
import { isEveryEnabled, isSomeEnabled, toEnableAll } from '@/utils/objects'
import { PAYMENT_METHODS } from '@/lib/constants/paymentsConstants'
import { SALE_INCLUDE } from '@/lib/constants/salesConstants'
import { HttpError } from '@/errors/HttpError'
import { Temporal } from 'temporal-polyfill'
import { SaleDetailsRowSchema } from '@/schemas/dbSchemas'
import { getSaleRequestHash } from '@/lib/saleIdempotency'
import { validateSaleAmounts, validateSaleProducts } from '@/validations/saleValidations'
import { addListFilter, addPriceFilter } from '@/lib/sqlFilters'

export function getSalePaymentMethod (query: GetSalesRequestQuery): PaymentMethods {
  const methods: Record<string, boolean> = {}

  for (const METHOD of PAYMENT_METHODS) {
    const m = METHOD.toLowerCase()
    methods[m] = false
  }

  if (!query.paymentMethod) return methods as PaymentMethods
  
  const items = query.paymentMethod.split(',')

  if (items.some((i) => i === 'any')) return toEnableAll(methods) as PaymentMethods

  for (const item of items) {
    if (!item || !(item in methods)) continue

    methods[item] = true
  }

  return methods as PaymentMethods
}

/**
 * @throws HTTPError
 */
export function getSalesQueryOptions (query: GetSalesRequestQuery): SalesExtendedQueryOptions {
  const pagination = createPagination(query)
  if (!pagination.success) {
    throw new HttpError(pagination.error, null, pagination.status)
  }

  const { currency, since, until } = query

  const paymentMethod = getSalePaymentMethod(query)
  const include = getSaleIncludeOptions(query, Object.values(paymentMethod).some((m) => m))

  const extendedQueryOptions: SalesExtendedQueryOptions = {
    limit: pagination.limit,
    cursor: pagination.cursor,
    include,
    paymentMethod,
    currency,
    since,
    until
  }
  
  return extendedQueryOptions
}

export function getSaleIncludeOptions (query: GetSalesRequestQuery, queryHasPaymentMethod: boolean): SaleInclude {
  const include = { ...SALE_INCLUDE }

  if (!query.include && !queryHasPaymentMethod) return include

  const items = query.include?.split(',') ?? []

  if (items.some((i) => i === 'all')) {
    return toEnableAll(include) as SaleInclude
  }

  for (const item of items) {
    if (!item || !(item in SALE_INCLUDE)) continue

    include[item as SaleIncludeOption] = true
  }

  if (queryHasPaymentMethod) include.payments = true

  return include
}

export async function getSalesService (query: SalesExtendedQueryOptions): Promise<SalesServiceResult> {
  const { sales, nextCursor } = await getSales(query)

  return {
    sales,
    nextCursor
  }
}

function getSalesStatementParams (props: SalesExtendedQueryOptions): DatabaseStatements {
  const { cursor, limit, include, since, until, currency, paymentMethod, filters } = props

  const conditions: string[] = []
  const salesArgs: InValue[] = []

  const lastId = cursor?.lastId ?? null
  if (lastId) {
    conditions.push('s.id > ?')
    salesArgs.push(lastId)
  }

  if (since) {
    conditions.push('s.createdAt >= ?')
    salesArgs.push(since)
  }

  if (until) {
    conditions.push('s.createdAt < ?')
    salesArgs.push(until)
  }

  if (currency) {
    conditions.push('s.currency = ?')
    salesArgs.push(currency.toUpperCase())
  }

  // === NUEVO: Filtro EXISTS para métodos de pago ===
  const somePaymentMethod = isSomeEnabled(paymentMethod)
  const everyPaymentMethod = isEveryEnabled(paymentMethod)

  if (somePaymentMethod && !everyPaymentMethod) {
    const methods: string[] = []
    
    for (const METHOD of PAYMENT_METHODS) {
      const m = METHOD.toLowerCase() as PaymentMethod
      if (!paymentMethod[m]) continue

      methods.push('sp.paymentMethod = ?')
      salesArgs.push(METHOD)
    }

    if (methods.length > 0) {
      conditions.push(`EXISTS (
        SELECT 1 FROM salePayments sp 
        WHERE sp.saleId = s.id AND (${methods.join(' OR ')})
      )`)
    }
  }

  if (filters) {
    addListFilter('s.currency', filters.currencies, conditions, salesArgs)
    addListFilter('s.status', filters.statuses, conditions, salesArgs)
    addListFilter('s.paymentStatus', filters.paymentStatuses, conditions, salesArgs)
    addListFilter('s.documentType', filters.documentTypes, conditions, salesArgs)
    addListFilter('s.saleType', filters.saleTypes, conditions, salesArgs)
    addPriceFilter('s.total', 's.currency', filters.total, conditions, salesArgs)

    if (filters.since !== undefined) {
      conditions.push('s.createdAt >= ?')
      salesArgs.push(filters.since)
    }

    if (filters.until !== undefined) {
      conditions.push('s.createdAt < ?')
      salesArgs.push(filters.until)
    }

    if (filters.paymentMethods !== undefined) {
      const paymentConditions: string[] = []

      addListFilter(
        'sp.paymentMethod',
        filters.paymentMethods,
        paymentConditions,
        salesArgs
      )

      conditions.push(`EXISTS (
        SELECT 1 FROM salePayments sp
        WHERE sp.saleId = s.id
        AND (${paymentConditions.join(' AND ')})
      )`)
    }
  }

  const whereClause = conditions.length > 0
    ? `WHERE ${conditions.join(' AND ')}`
    : ''

  const salesQuery = `
    SELECT s.* FROM sales s
    ${whereClause}
    ORDER BY s.id ASC
    LIMIT ?
  `

  salesArgs.push(limit)

  const paymentsQuery = `
    SELECT * FROM salePayments
    WHERE saleId IN (SELECT id FROM (${salesQuery}))
  `

  const detailsQuery = `
    SELECT * FROM saleDetails
    WHERE saleId IN (SELECT id FROM (${salesQuery}))
  `
  
  const stmts: DatabaseStatements = [{ sql: salesQuery, args: salesArgs }]

  if (include.payments) stmts.push({ sql: paymentsQuery, args: salesArgs })
  if (include.details) stmts.push({ sql: detailsQuery, args: salesArgs })

  return stmts
}

export async function getSales ({ cursor, limit, include, ...rest }: SalesExtendedQueryOptions): Promise<SalesServiceResult> {
  const stmts = getSalesStatementParams({ cursor, limit: limit + 1, include, ...rest })  
  const results = await db.batch(stmts)

  let resultIdx = 0
  const salesResult = results[resultIdx++]
  const paymentsResult = include.payments ? results[resultIdx++] : null
  const detailsResult = include.details ? results[resultIdx++] : null

  if (!salesResult?.rows) {
    return {
      sales: [],
      nextCursor: null
    }
  }

  const hasMore = salesResult.rows.length > limit
  const salesRows = hasMore ? salesResult.rows.slice(0, limit) : salesResult.rows
  
  if (salesRows.length === 0) {
    return { nextCursor: null, sales: [] }
  }

  const paymentsRows = paymentsResult?.rows ?? []
  const detailsRows = detailsResult?.rows ?? []

  const indexedPayments = indexArray(paymentsRows as unknown as SalePayment[], 'saleId')
  const indexedDetails = indexArray(detailsRows as unknown as SaleDetail[], 'saleId')

  const sales: Sale[] = []

  for (const row of salesRows) {
    const saleValidation = SaleSchema.safeParse(row)
    if (!saleValidation.success) continue

    const sale = saleValidation.data
    
    if (include.payments) {
      const payments = indexedPayments.get(sale.id) ?? []
      
      ;(sale as SaleWithPayments).payments = payments
    }

    if (include.details) {
      const details = indexedDetails.get(sale.id) ?? []
      
      ;(sale as SaleWithDetails).details = details
    }

    sales.push(sale)
  }

  const nextCursor = hasMore
    ? createCursor(sales.at(-1)?.id)
    : null
  
  return {
    sales,
    nextCursor
  }
}

function getSaleStatementsParams (id: string, include: SaleInclude): (InStatement | [string, (InArgs | undefined)?])[] {
  const saleQuery = `
    SELECT * FROM sales
    WHERE id = ?
  `

  const paymentsQuery = `
    SELECT * FROM salePayments
    WHERE saleId = ?
  `

  const detailsQuery = `
    SELECT * FROM saleDetails
    WHERE saleId = ?
  `
  
  const stmts = [{ sql: saleQuery, args: [id] }]

  if (include.payments) stmts.push({ sql: paymentsQuery, args: [id] })
  if (include.details) stmts.push({ sql: detailsQuery, args: [id] })

  return stmts
}

export async function getSaleById (id: string, include: SaleInclude): Promise<Sale | SaleWithDetails | SaleWithPayments | SaleFull | undefined> {
  const stmts = getSaleStatementsParams(id, include)

  const result = await db.batch(stmts)

  let resultIdx = 0
  const saleResult = result[resultIdx++]
  const paymentsResult = include.payments ? result[resultIdx++] : null
  const detailsResult = include.details ? result[resultIdx++] : null

  const saleValidation = SaleSchema.safeParse(saleResult?.rows[0])
  if (!saleValidation.success) return

  const sale = saleValidation.data

  const paymentsRows = paymentsResult?.rows ?? []
  const detailsRows = detailsResult?.rows ?? []

  if (include.payments) {
    const salePayments: SalePayment[] = []

    for (const paymentRow of paymentsRows) {
      const salePaymentValidation = SalePaymentSchema.safeParse(paymentRow)
      
      if (!salePaymentValidation.success) continue   

      const salePayment = salePaymentValidation.data
      salePayments.push(salePayment)
    }

    ;(sale as SaleWithPayments).payments = salePayments
  }
  
  if (include.details) {
    const saleDetails: SaleDetail[] = []

    for (const detailRow of detailsRows) {
      const saleDetailRowValidation = SaleDetailsRowSchema.safeParse(detailRow)
      
      if (!saleDetailRowValidation.success) continue

      console.log({ saleDetailRowValidation })

      const snapshot = JSON.parse(saleDetailRowValidation.data.snapshot) ?? {}
      const saleDetailValidation = SaleDetailSchema.safeParse({ ...saleDetailRowValidation.data, snapshot })

      console.log({ saleDetailValidation })

      if (!saleDetailValidation.success) continue
      
      const saleDetail = saleDetailValidation.data
      saleDetails.push(saleDetail)
    }

    ;(sale as SaleWithDetails).details = saleDetails
  }
  
  return sale
}

function getCreateSaleStatements (sale: SaleFull, requestId: string, requestHash: string): CheckedDatabaseStatement[] {
  /* Sales */
  const salesArgs: InArgs = [
    sale.id,
    sale.createdAt,
    sale.lastModified,
    sale.total,
    sale.totalDiscount,
    sale.generalDiscount,
    sale.generalDiscountType,
    sale.generalDiscountAmount,
    sale.subtotal,
    sale.taxableNet,
    sale.exemptNet,
    sale.ivaAmount,
    sale.currency,
    sale.exchangeRate,
    sale.status,
    sale.paymentStatus,
    sale.documentType,
    sale.saleType,
    sale.documentSerie,
    sale.documentNumber,
    sale.clientId,
    sale.userId,
    requestId,
    requestHash
  ]
  const salesQuery = `
    INSERT INTO sales (
      id,
      createdAt,
      lastModified,
      total,
      totalDiscount,
      generalDiscount,
      generalDiscountType,
      generalDiscountAmount,
      subtotal,
      taxableNet,
      exemptNet,
      ivaAmount,
      currency,
      exchangeRate,
      status,
      paymentStatus,
      documentType,
      saleType,
      documentSerie,
      documentNumber,
      clientId,
      userId,
      requestId,
      requestHash
    )
    VALUES (${salesArgs.map(() => '?').join(', ')})
  `
  const { details, payments } = sale

  /* Payments */
  const paymentsArgs: InArgs = []
  const paymentsPlaceholders: string[] = []

  for (const payment of payments) {
    const paymentArgs: InArgs = [
      payment.id,
      payment.saleId,
      payment.amountPaid,
      payment.currency,
      payment.exchangeRate,
      payment.paymentMethod,
      payment.createdAt
    ]

    paymentsArgs.push(...paymentArgs)
    paymentsPlaceholders.push(`(${paymentArgs.map(() => '?').join(', ')})`)
  }

  const paymentsQuery = `
    INSERT INTO salePayments (
      id, saleId, amountPaid, currency,
      exchangeRate, paymentMethod, createdAt
    )
    VALUES ${paymentsPlaceholders.join(', ')}
  `
  
  /* Details */
  const detailsArgs: InArgs = []
  const detailsPlaceholders: string[] = []

  for (const detail of details) {
    const detailArgs: InArgs = [
      detail.id,
      detail.saleId,
      detail.productId,
      detail.quantity,
      detail.unitPriceAtMoment,
      detail.currency,
      detail.discount,
      detail.ivaRate,
      JSON.stringify(detail.snapshot)
    ]
    detailsArgs.push(...detailArgs)
    detailsPlaceholders.push(`(${detailArgs.map(() => '?').join(', ')})`)
  }

  const detailsQuery = `
    INSERT INTO saleDetails (
      id, saleId, productId, quantity,
      unitPriceAtMoment, currency, discount,
      ivaRate, snapshot
    )
    VALUES ${detailsPlaceholders.join(', ')}`

  /* Stock */
  const quantitiesByProduct = new Map<string, number>()

  for (const detail of details) {
    const quantity = quantitiesByProduct.get(detail.productId) ?? 0
    const totalQuantity = quantity + detail.quantity

    if (!Number.isFinite(totalQuantity)) {
      throw new Error('Cantidad acumulada inválida')
    }

    quantitiesByProduct.set(detail.productId, totalQuantity)
  }

  const stockStmts: CheckedDatabaseStatement[] = []

  for (const [productId, quantity] of quantitiesByProduct) {
    stockStmts.push({
      sql: `
        INSERT INTO stockMovements (
          id,
          productId,
          saleId,
          type,
          quantityDelta,
          stockBefore,
          stockAfter,
          createdAt
        )
        SELECT ?, id, ?, 'SALE', -?, stock, stock - ?, ?
        FROM products
        WHERE id = ?
      `,
      args: [
        crypto.randomUUID(),
        sale.id,
        quantity,
        quantity,
        sale.createdAt,
        productId
      ],
      expectedRowsAffected: 1
    })

    stockStmts.push({
      sql: `
        UPDATE products
        SET stock = stock - ?
        WHERE id = ?
      `,
      args: [quantity, productId],
      expectedRowsAffected: 1
    })
  }

  const stmts: CheckedDatabaseStatement[] = [
    {
      sql: salesQuery,
      args: salesArgs,
      expectedRowsAffected: 1
    },
    ...stockStmts
  ]

  if (payments.length > 0) {
    stmts.push({
      sql: paymentsQuery,
      args: paymentsArgs,
      expectedRowsAffected: payments.length
    })
  }

  if (details.length > 0) {
    stmts.push({
      sql: detailsQuery,
      args: detailsArgs,
      expectedRowsAffected: details.length
    })
  }

  return stmts
}

export async function createSaleByPayload (payload: SalePayload, requestId: string): Promise<{ success: true; saleId: string }> {
  const requestHash = getSaleRequestHash(payload)
  const transaction = await db.transaction('write')

  try {
    const existing = await transaction.execute({
      sql: `
        SELECT id, requestHash
        FROM sales
        WHERE requestId = ?
      `,
      args: [requestId]
    })

    const previousSale = existing.rows[0]
    if (previousSale) {
      if (previousSale.requestHash !== requestHash) {
        throw new HttpError(
          'La operación ya existe con datos diferentes',
          null,
          409
        )
      }

      await transaction.rollback()

      return {
        success: true,
        saleId: String(previousSale.id)
      }
    }

    const amountsError = validateSaleAmounts(payload)
    if (amountsError) {
      throw new HttpError(amountsError, null, 400)
    }

    const productsError = await validateSaleProducts(payload, transaction)
    if (productsError) {
      throw new HttpError(productsError, null, 400)
    }

    const sale = structureSaleByPayload(payload)
    if (!sale) {
      throw new HttpError('Payload inválido', null, 400)
    }

    const stmts = getCreateSaleStatements(sale, requestId, requestHash)
    const packages = await salePackageStatements(transaction, payload, sale.id)
    stmts.splice(1, 0, ...packages.before)
    stmts.push(...packages.after)
    const results = await transaction.batch(
      stmts.map(({ sql, args }) => ({ sql, args }))
    )

    for (const [index, stmt] of stmts.entries()) {
      const result = results[index]

      if (result?.rowsAffected !== stmt.expectedRowsAffected) {
        throw new Error(
          `Escritura incorrecta en la sentencia ${index + 1}: ` +
          `se esperaban ${stmt.expectedRowsAffected} filas, ` +
          `se afectaron ${result?.rowsAffected ?? 0}`
        )
      }
    }

    await transaction.commit()
    notifySyncCommit()

    return {
      success: true,
      saleId: sale.id
    }
  } catch (error) {
    if (!transaction.closed) {
      await transaction.rollback()
    }

    throw error
  } finally {
    transaction.close()
  }
}

function structureSaleByPayload (payload: SalePayload): SaleFull | null {
  const saleId = crypto.randomUUID()
  const now = Temporal.Now.instant().toString()
  
  return {
    id: saleId,
    clientId: payload.clientId,
    createdAt: now,
    currency: payload.currency,
    exchangeRate: payload.exchangeRate,
    details: payload.details.map((d) => ({
      id: crypto.randomUUID(),
      currency: d.currency,
      discount: d.discount,
      ivaRate: d.ivaRate,
      productId: d.productId,
      quantity: d.quantity,
      saleId: saleId,
      unitPriceAtMoment: d.unitPriceAtMoment,
      snapshot: JSON.parse(d.snapshot)
    })),
    documentNumber: null,
    documentSerie: null,
    documentType: payload.documentType,
    generalDiscount: payload.generalDiscount,
    generalDiscountType: payload.generalDiscountType,
    generalDiscountAmount: payload.generalDiscountAmount,
    lastModified: now,
    paymentStatus: 'PAID',
    payments: payload.payments.map((p) => ({
      id: crypto.randomUUID(),
      amountPaid: p.amountPaid,
      createdAt: p.createdAt ?? now,
      currency: p.currency,
      exchangeRate: p.exchangeRate,
      paymentMethod: p.paymentMethod,
      saleId: saleId
    })),
    saleType: payload.saleType,
    status: 'COMPLETED',
    total: payload.total,
    totalDiscount: payload.totalDiscount,
    subtotal: payload.subtotal,
    taxableNet: payload.taxableNet,
    exemptNet: payload.exemptNet,
    ivaAmount: payload.ivaAmount,
    userId: payload.userId
  }
}

/* 
CREATE TABLE sales (                                                                                                         
  id TEXT PRIMARY KEY,                                                                                                         
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,                                                    
  last_modified TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,                                                 
  total INTEGER NOT NULL,                                                                                                      
  total_discount INTEGER NOT NULL DEFAULT 0,                                                                                   
  general_discount INTEGER NOT NULL DEFAULT 0,                                                                                 
  currency TEXT NOT NULL,                                                                                                      
  status TEXT NOT NULL,                                                                                                        
  payment_status TEXT NOT NULL,                                                                                                
  document_type TEXT NOT NULL,                                                                                                 
  sale_type TEXT NOT NULL,                                                                                                     
  -- Campos fiscales nuevos                                                                                                    
  document_serie TEXT NULL,                                                                                                    
  document_number TEXT NULL,                                                                                                   
  client_id TEXT NULL,                                                                                                         
  user_id TEXT NULL                                                                                                            
);   
*/
