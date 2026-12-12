import type z from 'zod'
import type { Cursor } from './cursorTypes'
import type { SaleDetailSchema, SaleFullSchema, SalePayloadSchema, SalePaymentSchema, SaleSchema, SalesFiltersSchema, SalesQuerySchema, SaleWithDetailsSchema, SaleWithPaymentsSchema } from '@/schemas/salesSchemas'
import type { Request } from 'express'
import type { Currency } from './currenciesTypes'
import type { SALE_DOCUMENT_TYPE, SALE_INCLUDE, SALE_TYPE } from '@/lib/constants/salesConstants'
import type { PAYMENT_METHODS } from '@/lib/constants/paymentsConstants'

export type Sale = z.infer<typeof SaleSchema>
export type SaleDetail = z.infer<typeof SaleDetailSchema>
export type SaleWithDetails = z.infer<typeof SaleWithDetailsSchema>
export type SalePayment = z.infer<typeof SalePaymentSchema>
export type SaleWithPayments = z.infer<typeof SaleWithPaymentsSchema>
export type SaleFull = z.infer<typeof SaleFullSchema>

export type GetSalesRequest = Request<null, null, null, {
  limit?: string
  cursor?: string
  include?: string
  paymentMethod?: string
  [key: string]: string | undefined
} & SalesQueryOptions>

export type GetSalesRequestQuery = GetSalesRequest['query']

export type GetSaleRequest = Request<{ id: string }, null, null, {
  include?: string
}>

export type SaleInclude = typeof SALE_INCLUDE
export type SaleIncludeOption = keyof SaleInclude
export type PaymentMethodList = typeof PAYMENT_METHODS
export type PaymentMethod = Lowercase<PaymentMethodList[number]>
export type PaymentMethods = Record<PaymentMethod, boolean>

export interface SalesQueryOptions {
  since?: string
  until?: string
  currency?: Currency
}

export type SalesFilters = z.infer<typeof SalesFiltersSchema>
export type SalesQuery = z.infer<typeof SalesQuerySchema>

export interface SalesExtendedQueryOptions extends SalesQueryOptions {
  limit: number
  cursor: Cursor | null
  include: Record<SaleIncludeOption, boolean>
  paymentMethod: Record<PaymentMethod, boolean>
  filters?: SalesFilters
}

export interface SalesServiceResult {
  sales: Sale[]
  nextCursor: Cursor | null
}

export type DocumentType = typeof SALE_DOCUMENT_TYPE[number]
export type SaleType = typeof SALE_TYPE[number]

export interface Payment {
  id: string
  amountPaid: number
  currency: Currency
  paymentMethod: string
  exchangeRate?: number
  createdAt?: string
}

export type SalePayload = z.infer<typeof SalePayloadSchema>
