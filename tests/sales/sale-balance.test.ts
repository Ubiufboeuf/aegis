import { describe, expect, test } from 'bun:test'
import { validateSaleAmounts } from '@/validations/saleValidations'
import { SalePayloadSchema } from '@/schemas/salesSchemas'
import { getExchangeRate } from '@/lib/currencies'
import type { SalePayload } from '@/types/salesTypes'
import type { Currency } from '@/types/currenciesTypes'

type Payment = SalePayload['payments'][number]

function payment (currency: Currency, amountPaid: number): Payment {
  return { currency, amountPaid, paymentMethod: 'CASH', exchangeRate: getExchangeRate(currency) }
}

function payload (currency: Currency, payments: Payment[]): SalePayload {
  return {
    documentType: 'RECEIPT',
    saleType: 'IMMEDIATE',
    currency,
    exchangeRate: getExchangeRate(currency),
    userId: null,
    cashierId: 'test',
    clientId: null,
    subtotal: 120,
    totalDiscount: 0,
    generalDiscount: 0,
    generalDiscountType: '%',
    generalDiscountAmount: 0,
    total: 120,
    taxableNet: 98,
    exemptNet: 0,
    ivaAmount: 22,
    details: [{
      productId: 'c65b575b-5c1c-4dc2-88a8-a39a1237b180',
      quantity: 1,
      unitPriceAtMoment: 120,
      currency,
      ivaRate: 22,
      discount: 0,
      discountType: '%',
      snapshot: '{}'
    }],
    payments
  }
}

const cases: { name: string, currency: Currency, payments: Payment[], accepted: boolean }[] = [
  { name: 'USD exacto', currency: 'USD', payments: [payment('USD', 120)], accepted: true },
  { name: 'UYU equivalente exacto', currency: 'USD', payments: [payment('UYU', 4855)], accepted: true },
  { name: 'UYU un centésimo menos', currency: 'USD', payments: [payment('UYU', 4854)], accepted: false },
  { name: 'UYU un centésimo más', currency: 'USD', payments: [payment('UYU', 4856)], accepted: true },
  { name: 'USD un centésimo menos', currency: 'USD', payments: [payment('USD', 119)], accepted: false },
  { name: 'Tres monedas exactas', currency: 'USD', payments: [payment('USD', 50), payment('EUR', 50), payment('UYU', 564)], accepted: true },
  { name: 'Tres monedas con faltante', currency: 'USD', payments: [payment('USD', 50), payment('EUR', 50), payment('UYU', 563)], accepted: false },
  { name: 'Tres monedas con vuelto', currency: 'USD', payments: [payment('USD', 50), payment('EUR', 50), payment('UYU', 565)], accepted: true },
  { name: 'EUR exacto', currency: 'EUR', payments: [payment('EUR', 120)], accepted: true },
  { name: 'UYU exacto', currency: 'UYU', payments: [payment('UYU', 120)], accepted: true }
]

describe('Validación del saldo de cobro', () => {
  for (const entry of cases) {
    test(entry.name, () => {
      const input = SalePayloadSchema.parse(payload(entry.currency, entry.payments))
      expect(validateSaleAmounts(input)).toBe(entry.accepted ? null : 'El pago no cubre el importe de la venta')
    })
  }
})
