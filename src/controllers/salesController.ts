import { HttpError } from '@/errors/HttpError'
import { SalePayloadSchema, SalesQuerySchema } from '@/schemas/salesSchemas'
import { cursorToB64 } from '@/services/cursorService'
import { createSaleByPayload, getSaleById, getSaleIncludeOptions, getSalesQueryOptions, getSalesService } from '@/services/salesService'
import type { GetSaleRequest, GetSalesRequest } from '@/types/salesTypes'
import { getBody } from '@/utils/request'
import { failure, success } from '@/utils/response'
import type { Request, Response } from 'express'
import z from 'zod'

export async function getSales (req: GetSalesRequest, res: Response) {
  let options
  try { 
    options = getSalesQueryOptions(req.query)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    if (err instanceof Error) {
      return failure(res, err.message, { status: 500 })
    }

    return failure(res, 'Error desconocido', { status: 500 })
  }

  const result = await getSalesService(options)

  if ('nextCursor' in result) { 
    return success(res, {
      sales: result.sales,
      nextCursor: result.nextCursor ? cursorToB64(result.nextCursor) : null
    })
  }

  return success(res, { sales: result })
}

export async function createSale (req: Request, res: Response) {
  const requestIdValidation = z.uuid({ version: 'v4'}).safeParse(req.header('Idempotency-Key'))

  if (!requestIdValidation.success) {
    return failure(res, 'Identificador de operación inválido', { status: 400 })
  }

  const requestId = requestIdValidation.data.toLowerCase()

  let json: unknown

  try {
    const body = await getBody(req)
    json = JSON.parse(String(body))
  } catch {
    return failure(res, 'JSON inválido', { status: 400 })
  }

  const validation = SalePayloadSchema.safeParse(json)
  if (!validation.success) {
    return failure(res, 'Payload de la venta inválido', {
      status: 400
    })
  }

  try {
    const result = await createSaleByPayload(validation.data, requestId)

    return success(res, result)
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, { status: err.statusCode })
    }

    console.error('Error al registrar la venta:', err)

    return failure(res, 'No se pudo confirmar el registro de la venta', { status: 500 })
  }
}

export async function getSale (req: GetSaleRequest, res: Response) {
  const { id } = req.params

  const include = getSaleIncludeOptions(req.query, false)
  const sale = await getSaleById(id, include)
  if (!sale) {
    return failure(res, 'No se encontró la venta', { status: 404 })
  }
  
  success(res, { sale })
}

export async function querySales (req: Request, res: Response) {
  const validation = SalesQuerySchema.safeParse(req.body)

  if (!validation.success) {
    return failure(res, 'Filtros de ventas inválidos', {
      status: 400
    })
  }

  const { limit, cursor, include, filters } = validation.data

  try {
    const options = getSalesQueryOptions({
      limit: String(limit),
      cursor: cursor ?? undefined,
      include: include?.join(',')
    })

    if (cursor === '' || (cursor && !options.cursor)) {
      return failure(res, 'Cursor inválido', {
        status: 400
      })
    }

    const { sales, nextCursor } = await getSalesService({
      ...options,
      filters
    })

    return success(res, {
      sales,
      nextCursor: nextCursor
        ? cursorToB64(nextCursor)
        : null
    })
  } catch (err) {
    if (err instanceof HttpError) {
      return failure(res, err.message, {
        status: err.statusCode
      })
    }

    console.error(err)

    return failure(res, 'Error consultando ventas', {
      status: 500
    })
  }
}
