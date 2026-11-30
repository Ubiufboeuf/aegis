import type { Request, Response } from 'express'
import { getKPIsService } from '@/services/dashboard/kpisService'
import {
  CURRENCIES,
  DEFAULT_CURRENCY
} from '@/lib/constants/currenciesConstants'
import { success, failure } from '@/utils/response'

export async function getKPIs (req: Request, res: Response) {
  const currency = CURRENCIES.find((currency) => currency === (req.query.currency ?? DEFAULT_CURRENCY))

  if (!currency) {
    return failure(res, 'Moneda inválida', { status: 400 })
  }

  try {
    const kpis = await getKPIsService(currency)

    return success(res, { kpis })
  } catch (err) {
    console.error(err)

    return failure(res, 'Error obteniendo los KPIs', {
      status: 500
    })
  }
}
