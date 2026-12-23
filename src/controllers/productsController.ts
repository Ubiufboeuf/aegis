import { updateProductService } from '@/services/productUpdateService'
import { HttpError } from '@/errors/HttpError'
import { ProductsQuerySchema } from '@/schemas/productsSchemas'
import { cursorToB64 } from '@/services/cursorService'
import { createProductService, getProductById, getProductCodesService, getProductIncludeOptions, getProductsQueryOptions, getProductsResolvingCodes, getProductsService } from '@/services/productsService'
import type { GetProductRequest, GetProductsRequest } from '@/types/productsTypes'
import { getBody } from '@/utils/request'
import { failure, success } from '@/utils/response'
import type { Request, Response } from 'express'
import { parseProductCreation } from '@/lib/products/parseProductCreation'
import { getProductImagesService, getProductImageService, getProductThumbnailService } from '@/services/productImagesService'

export async function getProducts (req: GetProductsRequest, res: Response) {
  let options
  try {
    options = getProductsQueryOptions(req.query)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    return failure(res, 'Error interno del servidor', { status: 500 })
  }

  const result = await getProductsService(options)

  if ('nextCursor' in result) { 
    return success(res, {
      products: result.products,
      nextCursor: result.nextCursor ? cursorToB64(result.nextCursor) : null
    })
  }

  return success(res, { products: result })
}

export async function createProduct (req: Request, res: Response) {
  let input

  try {
    input = await parseProductCreation(req, res)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    console.error(err)

    return failure(res, 'Error procesando la solicitud', { status: 500 })
  }

  const result = await createProductService(input.data, input.images)

  if (!result.success) {
    return failure(res, result.error, { status: result.status })
  }

  return success(res, {
    product: result.product,
    msg: '¡Producto creado exitosamente!'
  })
}

export async function getProduct (req: GetProductRequest, res: Response) {
  const { id } = req.params

  const include = getProductIncludeOptions(req.query)

  const product = await getProductById({ id, include })
  if (!product) {
    return failure(res, 'No se encontró el producto', { status: 404 })
  }
  
  success(res, { product })
}

export async function getProductCodes (req: GetProductRequest, res: Response) {
  const { id } = req.params

  const result = await getProductCodesService(id, req.query)

  if ('nextCursor' in result) {
    return success(res, {
      codes: result.codes,
      nextCursor: result.nextCursor ? cursorToB64(result.nextCursor) : null
    })
  }
  
  return success(res, { codes: result })
}

export async function resolveCodes (req: Request, res: Response) {
  const body = await getBody(req)
  const codes = JSON.parse(body as string)
  
  if (!Array.isArray(codes) || codes.length === 0) {
    return failure(res, 'Cuerpo de la petición inválido. Se espera una lista de códigos', { status: 400 })
  }
  
  const products = await getProductsResolvingCodes(codes)

  success(res, { products })
}

export async function queryProducts (req: Request, res: Response) {
  const validation = ProductsQuerySchema.safeParse(req.body)

  if (!validation.success) {
    return failure(res, 'Filtros de productos inválidos', {
      status: 400
    })
  }

  const { limit, cursor, include, code, filters } = validation.data

  try {
    const options = getProductsQueryOptions({
      limit: String(limit),
      cursor: cursor ?? undefined,
      include: include?.join(','),
      code
    })

    if (cursor && !options.cursor) {
      return failure(res, 'Cursor inválido', { status: 400 })
    }

    const result = await getProductsService({ ...options, filters })

    if ('nextCursor' in result) {
      return success(res, {
        products: result.products,
        nextCursor: result.nextCursor
          ? cursorToB64(result.nextCursor)
          : null
      })
    }

    return success(res, { products: result })
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, {
        status: err.statusCode
      })
    }

    console.error(err)

    return failure(res, 'Error consultando productos', {
      status: 500
    })
  }
}

export async function getProductImages (req: GetProductRequest, res: Response) {
  try {
    const images = await getProductImagesService(req.params.id)

    return success(res, { images })
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    console.error(err)

    return failure(res, 'Error consultando imágenes', { status: 500 })
  }
}

export async function getProductImage (req: Request<{ id: string; imageId: string }>, res: Response) {
  const { id, imageId } = req.params

  try {
    const image = await getProductImageService(id, imageId)

    res.set('Content-Type', image.contentType)
    res.set('Cache-Control', 'private, no-store')

    return res.send(image.data)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    console.error(err)

    return failure(res, 'Error recuperando la imagen', { status: 500 })
  }
}

export async function getProductThumbnail (req: Request<{ id: string; imageId: string }>, res: Response) {
  const { id, imageId } = req.params

  try {
    const thumbnail = await getProductThumbnailService(id, imageId)

    res.set('Content-Type', thumbnail.contentType)
    res.set('Cache-Control', 'private, max-age=86400')

    return res.send(thumbnail.data)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    console.error(err)

    return failure(res, 'Error recuperando la miniatura', { status: 500 })
  }
}

export async function updateProduct (req: Request<{ id: string }>, res: Response) {
  try {
    const input = req.is('multipart/form-data') ? await parseProductCreation(req, res) : { data: req.body, images: [] }
    await updateProductService(req.params.id, input.data, input.images)
    return success(res, { id: req.params.id })
  } catch (error) {
    if (error instanceof HttpError) return failure(res, error.message, { status: error.statusCode })
    console.error(error)
    return failure(res, 'No se pudo actualizar el producto', { status: 500 })
  }
}
