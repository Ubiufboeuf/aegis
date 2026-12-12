import { CURRENCIES } from '@/lib/constants/currenciesConstants'
import { getExchangeRate, toMinorUnits } from '@/lib/currencies'
import type { PriceRangeSchema } from '@/schemas/filtersSchemas'
import type { InValue } from '@libsql/client'
import type z from 'zod'

type PriceRange = z.infer<typeof PriceRangeSchema>

export function addPriceFilter (priceColumn: string, currencyColumn: string, range: PriceRange | undefined, conditions: string[], args: InValue[]) {
  if (!range) return

  const { min, max, currency } = range

  if (min === undefined && max === undefined) return

  const targetRate = BigInt(Math.round(toMinorUnits(getExchangeRate(currency))))

  const branches: string[] = []

  for (const source of CURRENCIES) {
    const sourceRate = BigInt(Math.round(toMinorUnits(getExchangeRate(source))))

    const branch = [`${currencyColumn} = ?`]
    args.push(source)

    if (min !== undefined) {
      const numerator = BigInt(min) * targetRate
      const bound = (numerator + sourceRate - 1n) / sourceRate

      branch.push(`${priceColumn} >= ?`)
      args.push(bound)
    }

    if (max !== undefined) {
      const bound = BigInt(max) * targetRate / sourceRate

      branch.push(`${priceColumn} <= ?`)
      args.push(bound)
    }

    branches.push(`(${branch.join(' AND ')})`)
  }

  conditions.push(`(${branches.join(' OR ')})`)
}

export function addListFilter (column: string, values: string[] | undefined, conditions: string[], args: InValue[]) {
  if (values === undefined) return

  if (values.length === 0) {
    conditions.push('1 = 0')
    return
  }

  const placeholders = values.map(() => '?').join(', ')

  conditions.push(`${column} IN (${placeholders})`)
  args.push(...values)
}
