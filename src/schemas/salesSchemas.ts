import z from 'zod'
import { SaleDetailsRowSchema, SalePaymentsRowSchema, SalesRowSchema } from './dbSchemas'
import { DISCOUNT_TYPES, SALE_DOCUMENT_TYPE, SALE_PAYMENT_STATUS, SALE_STATUS, SALE_TYPE } from '@/lib/constants/salesConstants'
import { CURRENCIES } from '@/lib/constants/currenciesConstants'
import { PAYMENT_METHODS } from '@/lib/constants/paymentsConstants'
import { ProductWithCodesSchema } from './productsSchemas'
import { CurrencyListSchema, PriceRangeSchema, QueryPaginationSchema } from './filtersSchemas'

export const SaleSchema = SalesRowSchema

export const SaleDetailSchema = SaleDetailsRowSchema.extend({ snapshot: ProductWithCodesSchema })
export const SaleWithDetailsSchema = SaleSchema.extend({
  details: z.array(SaleDetailSchema)
})

export const SalePaymentSchema = SalePaymentsRowSchema
export const SaleWithPaymentsSchema = SaleSchema.extend({
  payments: z.array(SalePaymentSchema)  
})

export const SaleFullSchema = SaleSchema.extend({
  details: z.array(SaleDetailSchema),
  payments: z.array(SalePaymentSchema)
})

export const SalePayloadSchema = z.object({
  autoOpenBoxes: z.boolean().optional(),
  documentType: z.enum(SALE_DOCUMENT_TYPE),
  saleType: z.enum(SALE_TYPE),
  currency: z.enum(CURRENCIES),
  exchangeRate: z.number().positive(),

  userId: z.string().nullable(),
  cashierId: z.string(),
  clientId: z.string().nullable(),

  subtotal: z.int().nonnegative(),
  totalDiscount: z.int().nonnegative(),
  generalDiscount: z.number().nonnegative(),
  generalDiscountType: z.enum(DISCOUNT_TYPES),
  generalDiscountAmount: z.int().nonnegative(),
  taxableNet: z.int().nonnegative(),
  exemptNet: z.int().nonnegative(),
  ivaAmount: z.int().nonnegative(),
  total: z.int().nonnegative(),

  details: z.array(z.object({
    productId: z.uuid({ version: 'v4' }),
    quantity: z.number().positive(),
    pack: z.object({ size: z.int().min(2).max(1000000), count: z.int().positive() }).optional(),
    unitPriceAtMoment: z.int().nonnegative(),
    ivaRate: z.union([
      z.literal(0),
      z.literal(10),
      z.literal(22)
    ]),
    discount: z.int().min(0).max(100),
    discountType: z.literal('%'),
    currency: z.enum(CURRENCIES),
    snapshot: z.string()
  })).min(1),

  payments: z.array(z.object({
    currency: z.enum(CURRENCIES),
    amountPaid: z.int().positive(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    exchangeRate: z.number().positive(),
    createdAt: z.iso.datetime().optional(),
    reference: z.string().optional()
  })),

  notes: z.string().optional()
})
.refine(
  (sale) => sale.generalDiscountType === '%'
    ? sale.generalDiscount <= 100
    : Number.isSafeInteger(sale.generalDiscount),
  {
    message: 'Valor del descuento general inválido',
    path: ['generalDiscount']
  }
)
.refine(
  (sale) => sale.generalDiscountAmount <= sale.totalDiscount,
  {
    message: 'Importe del descuento general inválido',
    path: ['generalDiscountAmount']
  }
)

export const SalesFiltersSchema = z.strictObject({
  since: z.iso.datetime({ precision: 3 }).optional(),
  until: z.iso.datetime({ precision: 3 }).optional(),

  currencies: CurrencyListSchema.optional(),
  total: PriceRangeSchema.optional(),

  paymentMethods: z.array(z.enum(PAYMENT_METHODS)).optional(),
  statuses: z.array(z.enum(SALE_STATUS)).optional(),
  paymentStatuses: z.array(z.enum(SALE_PAYMENT_STATUS)).optional(),
  documentTypes: z.array(z.enum(SALE_DOCUMENT_TYPE)).optional(),
  saleTypes: z.array(z.enum(SALE_TYPE)).optional()
}).refine(
  ({ since, until }) => (
    since === undefined ||
    until === undefined ||
    since < until
  ),
  { message: 'La fecha inicial debe ser anterior a la final' }
)

export const SalesQuerySchema = QueryPaginationSchema.extend({
  include: z.array(z.enum(['all', 'payments', 'details'])).optional(),
  filters: SalesFiltersSchema.optional()
})
