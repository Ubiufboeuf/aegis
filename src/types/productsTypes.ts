import type { ProductEventsRowSchema, ProductImagesRowSchema } from '@/schemas/dbSchemas'
import type { ProductCodeSchema, ProductWithEventsSchema, ProductFullSchema, ProductSchema, CreateProductSchema, ProductWithCodesSchema, ProductFiltersSchema, ProductsQuerySchema, ProductListItemSchema } from '@/schemas/productsSchemas'
import type z from 'zod'
import type { Cursor, Pagination, PaginationRequestQuery } from './cursorTypes'
import type { Request } from 'express'
import type { CreateResult } from './serviceTypes'
import type { PRODUCT_INCLUDE } from '@/lib/constants/productsConstants'

// === Schemas ===
export type Product = z.infer<typeof ProductSchema>
export type ProductListItem = z.infer<typeof ProductListItemSchema> & {
  codes?: ProductCode[]
  events?: ProductEvent[]
}
export type ProductCode = z.infer<typeof ProductCodeSchema>
export type ProductEvent = z.infer<typeof ProductEventsRowSchema>
export type ProductImage = z.infer<typeof ProductImagesRowSchema>
export type ProductWithCodes = z.infer<typeof ProductWithCodesSchema>
export type ProductWithEvents = z.infer<typeof ProductWithEventsSchema>
export type ProductFull = z.infer<typeof ProductFullSchema>
export type CreateProduct = z.infer<typeof CreateProductSchema>

// === Constants ===
export type ProductInclude = typeof PRODUCT_INCLUDE
export type ProductIncludeOption = keyof ProductInclude

// === HTTP ===
export type GetProductsRequest = Request<null, null, null, GetProductsRequestQuery>
export interface GetProductsRequestQuery extends PaginationRequestQuery {
  include?: string
  code?: string
  since?: string
}

export type GetProductRequest = Request<{ id: string }, null, null, GetProductRequestQuery>
export interface GetProductRequestQuery extends PaginationRequestQuery {
  include?: string
}

// === Search ===
export type ProductFilters = z.infer<typeof ProductFiltersSchema>
export type ProductsQuery = z.infer<typeof ProductsQuerySchema>

// === Images ===
export interface ProductImageInput {
  id: string
  data: Buffer
}

export interface ProductImageManifestEntry {
  id: string
  sha256: string
}

// === Props ===
export interface ProductsQueryOptions extends Pagination {
  include: Record<ProductIncludeOption, boolean>
  code?: string
  since?: string
  filters?: ProductFilters
}

export interface ProductQueryOptions {
  id: string
  include: Record<ProductIncludeOption, boolean>
}

export interface ProductCodesQueryOptions extends Pagination {
  id: string
}

// === Results ===
export type ProductsServiceResult = ProductListItem[] | {
  products: ProductListItem[]
  nextCursor: Cursor | null
}

export type ProductCodesServiceResult = ProductCode[] | {
  codes: ProductCode[]
  nextCursor: Cursor | null
}

export type CreateProductResult = CreateResult<{
  product: CreateProduct
}>
