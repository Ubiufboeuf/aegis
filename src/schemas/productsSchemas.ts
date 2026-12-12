import z from 'zod'
import { ProductCodesRowSchema, ProductEventsRowSchema, ProductsRowSchema } from './dbSchemas'
import { CurrencyListSchema, PriceRangeSchema, QueryPaginationSchema, StockRangeSchema } from './filtersSchemas'

export const ProductCodeSchema = ProductCodesRowSchema.extend({
  isMain: z.union([
    z.boolean(),
    z.literal(0),
    z.literal(1),
    z.literal('0'),
    z.literal('1')
  ]).transform((value) => (
    value === true || value === 1 || value === '1'
  ))
})

export const ProductSchema = ProductsRowSchema

export const ProductWithCodesSchema = ProductsRowSchema.extend({
  codes: z.array(ProductCodeSchema).default([])
})

export const ProductWithEventsSchema = ProductsRowSchema.extend({
  events: z.array(ProductEventsRowSchema).default([])
})

export const ProductFullSchema = ProductSchema.extend({
  codes: z.array(ProductCodesRowSchema).default([]),
  events: z.array(ProductEventsRowSchema).default([])
})

export const CreateProductSchema = ProductSchema
  .partial()
  .required({ id: true })
  .extend({
    codes: z.array(
      ProductCodeSchema
        .omit({ id: true })
        .partial({ isMain: true })
    )
    .default([])
    .optional()
  })

export const StrictCreateProductSchema = CreateProductSchema.required({
  title: true,
  costPrice: true,
  costCurrency: true,
  salePrice: true,
  saleCurrency: true
})

export const ProductFiltersSchema = z.strictObject({
  costPrice: PriceRangeSchema.optional(),
  salePrice: PriceRangeSchema.optional(),
  costCurrencies: CurrencyListSchema.optional(),
  saleCurrencies: CurrencyListSchema.optional(),
  categories: z.array(z.string()).optional(),
  brands: z.array(z.string()).optional(),
  stock: StockRangeSchema.optional()
})

export const ProductsQuerySchema = QueryPaginationSchema.extend({
  include: z.array(z.enum(['all', 'codes', 'events'])).optional(),
  code: z.string().optional(),
  filters: ProductFiltersSchema.optional()
})
