import type { SalePayload } from '@/types/salesTypes'
import { convertToCurrency } from './currencies'

export function calculateSaleSummary (payload: SalePayload) {
  const {
    details,
    currency,
    generalDiscount,
    generalDiscountType
  } = payload

  let rawSubtotal = 0
  let rawItemsTotal = 0
  let taxableNetSum = 0
  let exemptNetSum = 0

  for (const detail of details) {
    const {
      quantity,
      unitPriceAtMoment,
      discount,
      ivaRate
    } = detail

    const rawTotal = unitPriceAtMoment * quantity
    const discountedTotal = rawTotal * (1 - discount / 100)

    rawSubtotal += convertToCurrency(
      rawTotal,
      detail.currency,
      currency
    )

    const lineTotal = convertToCurrency(
      discountedTotal,
      detail.currency,
      currency
    )

    const lineNet = lineTotal / (1 + ivaRate / 100)

    rawItemsTotal += lineTotal

    if (ivaRate === 0) {
      exemptNetSum += lineNet
    } else {
      taxableNetSum += lineNet
    }
  }

  const subtotal = Math.round(rawSubtotal)
  const itemsTotal = Math.round(rawItemsTotal)

  const generalDiscountAmount = generalDiscountType === '%'
    ? Math.round(itemsTotal * generalDiscount / 100)
    : generalDiscount

  if (generalDiscountAmount > itemsTotal) {
    throw new Error('El descuento general supera el importe de la venta')
  }

  const total = itemsTotal - generalDiscountAmount
  const totalDiscount = subtotal - total

  const factor = rawItemsTotal > 0
    ? total / rawItemsTotal
    : 0

  const exemptNet = Math.round(exemptNetSum * factor)

  const combinedNet = Math.round(
    (taxableNetSum + exemptNetSum) * factor
  )

  return {
    subtotal,
    totalDiscount,
    generalDiscountAmount,
    taxableNet: combinedNet - exemptNet,
    exemptNet,
    ivaAmount: total - combinedNet,
    total
  }
}
