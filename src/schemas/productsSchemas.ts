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

export const ProductListItemSchema = ProductSchema.extend({
  coverImageId: z.uuid({ version: 'v4' }).nullable()
})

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

export const CreateProductCodeSchema = z.strictObject({
  code: z.string().trim().min(1, 'El código no puede estar vacío'),
  type: ProductCodesRowSchema.shape.type,
  isMain: z.boolean()
})

export const CreateProductSchema = z.strictObject({
  id: z.uuid({ version: 'v4' }),
  title: z.string().trim().min(1, 'El título es obligatorio'),
  subtitle: z.string().trim().default(''),
  provider: z.string().trim().default(''),
  brand: z.string().trim().default(''),
  category: z.string().trim().default(''),
  costPrice: z.int().nonnegative(),
  costCurrency: ProductsRowSchema.shape.costCurrency,
  salePrice: z.int().nonnegative(),
  saleCurrency: ProductsRowSchema.shape.saleCurrency,
  stock: z.number().default(0),
  codes: z.array(CreateProductCodeSchema).default([])
}).superRefine((product, ctx) => {
  const codes = new Set<string>()
  let mainCodes = 0

  for (const [index, code] of product.codes.entries()) {
    if (codes.has(code.code)) {
      ctx.addIssue({
        code: 'custom',
        path: ['codes', index, 'code'],
        message: 'Código repetido'
      })
    }

    codes.add(code.code)

    if (code.isMain !== (code.type === 'MAIN')) {
      ctx.addIssue({
        code: 'custom',
        path: ['codes', index, 'type'],
        message: 'El tipo de código no coincide con su condición de principal'
      })
    }

    if (code.isMain) mainCodes++
  }

  if (mainCodes !== 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['codes'],
      message: mainCodes === 0
        ? 'El código principal es obligatorio'
        : 'Solo puede existir un código principal'
    })
  }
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
