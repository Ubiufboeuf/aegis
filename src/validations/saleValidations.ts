import type { SalePayload } from '@/types/salesTypes'
import { calculateSaleSummary } from '@/lib/sales'
import { convertToCurrency, getExchangeRate } from '@/lib/currencies'
import { DEFAULT_CURRENCY } from '@/lib/constants/currenciesConstants'
import { getProductById } from '@/services/productsService'
import type { Transaction } from '@libsql/client'

export function validateSaleAmounts (payload: SalePayload): string | null {
  if (payload.exchangeRate !== getExchangeRate(payload.currency)) {
    return 'Cotización de venta inválida'
  }

  let summary: ReturnType<typeof calculateSaleSummary>

  try {
    summary = calculateSaleSummary(payload)
  } catch {
    return 'Importes o descuentos inválidos'
  }

  const keys = Object.keys(summary) as (keyof typeof summary)[]

  for (const key of keys) {
    const amount = summary[key]

    if (!Number.isSafeInteger(amount) || amount < 0) {
      return `Importe inválido: ${key}`
    }

    if (payload[key] !== amount) {
      return `Importe inconsistente: ${key}`
    }
  }

  let rawPaymentsTotal = 0

  for (const payment of payload.payments) {
    if (payment.exchangeRate !== getExchangeRate(payment.currency)) {
      return 'Cotización de pago inválida'
    }

    rawPaymentsTotal += convertToCurrency(payment.amountPaid, payment.currency, DEFAULT_CURRENCY)
  }

  const paymentsTotal = Math.round(rawPaymentsTotal)
  const totalInDefaultCurrency = Math.round(convertToCurrency(summary.total, payload.currency, DEFAULT_CURRENCY))

  if (!Number.isSafeInteger(paymentsTotal) || !Number.isSafeInteger(totalInDefaultCurrency)) {
    return 'Importe monetario fuera de rango'
  }

  if (paymentsTotal < totalInDefaultCurrency) {
    return 'El pago no cubre el importe de la venta'
  }

  return null
}

export async function validateSaleProducts (payload: SalePayload, transaction: Transaction): Promise<string | null> {
  const products = new Map<string, string>()

  for (const detail of payload.details) {
    if (!products.has(detail.productId)) {
      const product = await getProductById({
        id: detail.productId,
        include: {
          codes: true,
          events: false
        }
      }, transaction)

      if (!product) {
        return `Producto inexistente: ${detail.productId}`
      }

      products.set(product.id, JSON.stringify(product))
    }

    detail.snapshot = products.get(detail.productId)!
  }

  return null
}
