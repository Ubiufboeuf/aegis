import type { Currency } from '@/types/currenciesTypes'

export const CURRENCIES = ['UYU', 'USD', 'EUR'] as const
export const DEFAULT_CURRENCY: Currency = 'UYU'
export const MINOR_UNIT_FACTOR = 100
