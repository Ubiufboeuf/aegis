import { CreateProductSchema, ProductFullSchema, ProductSchema } from '@/schemas/productsSchemas'
import type { CreateProduct, Product, ProductFull } from '@/types/productsTypes'
import type { Validation } from '@/types/validationTypes'

export function isValidProduct (data: unknown): data is Product {
  return ProductSchema.safeParse(data).success
}

export function isValidProductFull (data: unknown): data is ProductFull {
  return ProductFullSchema.safeParse(data).success
}

export function validateProductCreation (data: unknown): Validation<CreateProduct> {
  const validation = CreateProductSchema.safeParse(data)

  if (!validation.success) {
    const message = validation.error.issues.map((issue) => {
      const field = issue.path.join('.') || 'producto'
      return `${field}: ${issue.message}`
    }).join('\n')

    return {
      success: false,
      error: validation.error,
      userFriendlyError: message,
      status: 400
    }
  }

  return {
    success: true,
    data: validation.data
  }
}
