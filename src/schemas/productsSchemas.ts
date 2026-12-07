import z from 'zod'
import { ProductCodesRowSchema, ProductEventsRowSchema, ProductsRowSchema } from './dbSchemas'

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
