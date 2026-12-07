import z from 'zod'
import { SaleDetailsRowSchema, SalePaymentsRowSchema, SalesRowSchema } from './dbSchemas'
import { DISCOUNT_TYPES, SALE_DOCUMENT_TYPE, SALE_TYPE } from '@/lib/constants/salesConstants'
import { CURRENCIES } from '@/lib/constants/currenciesConstants'
import { PAYMENT_METHODS } from '@/lib/constants/paymentsConstants'
import { ProductWithCodesSchema } from './productsSchemas'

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
    productId: z.string(),
    quantity: z.number(),
    unitPriceAtMoment: z.number(),
    ivaRate: z.number(),
    discount: z.number(),
    currency: z.enum(CURRENCIES),
    snapshot: z.string()
  })),

  payments: z.array(z.object({
    currency: z.enum(CURRENCIES),
    amountPaid: z.number(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    exchangeRate: z.number().positive(),
    createdAt: z.string().optional(),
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
