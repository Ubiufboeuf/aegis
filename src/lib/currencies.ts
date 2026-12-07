import type { Currency } from '@/types/currenciesTypes'

export const CURRENCY_VALUE_IN_UYU: Record<Currency, number> = {
  UYU: 1,
  USD: 40.46,
  EUR: 45.36
}

export function getExchangeRate (currency: Currency) {
  return CURRENCY_VALUE_IN_UYU[currency]
}

export function convertToCurrency (amount: number, from: Currency, to: Currency): number {
  if (from === to) return amount

  return amount * (
    getExchangeRate(from) / getExchangeRate(to)
  )
}
