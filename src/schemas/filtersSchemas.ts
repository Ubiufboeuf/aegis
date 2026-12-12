import { CURRENCIES } from '@/lib/constants/currenciesConstants'
import z from 'zod'

export const CurrencySchema = z.enum(CURRENCIES)

export const CurrencyListSchema = z.array(CurrencySchema)

export const PriceRangeSchema = z.strictObject({
  min: z.int().nonnegative().optional(),
  max: z.int().nonnegative().optional(),
  currency: CurrencySchema
}).refine(
  ({ min, max }) => min === undefined || max === undefined || min <= max,
  { message: 'El precio mínimo no puede superar al máximo' }
)

export const StockRangeSchema = z.strictObject({
  min: z.number().optional(),
  max: z.number().optional()
}).refine(
  ({ min, max }) => min === undefined || max === undefined || min <= max,
  { message: 'El stock mínimo no puede superar al máximo' }
)

export const QueryPaginationSchema = z.strictObject({
  limit: z.int().positive().max(1000).default(50),
  cursor: z.string().nullable().optional()
})
