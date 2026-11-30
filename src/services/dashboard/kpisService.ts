import { db } from '@/config/db'
import type { Currency } from '@/types/currenciesTypes'
import { DEFAULT_CURRENCY } from '@/lib/constants/currenciesConstants'
import { Temporal } from 'temporal-polyfill'

const TIMEZONE = 'America/Montevideo'
const LOW_STOCK = 3

function getDayStart (date: Temporal.PlainDate) {
  return date
    .toZonedDateTime(TIMEZONE)
    .toInstant()
    .toString({ smallestUnit: 'second' })
    .slice(0, -1)
}

export async function getKPIsService (currency: Currency = DEFAULT_CURRENCY) {
  const today = Temporal.Now.plainDateISO(TIMEZONE)

  const todayStart = getDayStart(today)
  const yesterdayStart = getDayStart(today.subtract({ days: 1 }))
  const tomorrowStart = getDayStart(today.add({ days: 1 }))
  const weekStart = getDayStart(
    today.subtract({ days: today.dayOfWeek - 1 })
  )

  const [salesResult, productsResult, clientsResult] = await db.batch([
    {
      sql: `
        SELECT
          COALESCE(SUM(CASE
            WHEN createdAt >= ?1 AND currency = ?2
            THEN total ELSE 0
          END), 0) AS currentSales,

          COALESCE(SUM(CASE
            WHEN createdAt < ?1 AND currency = ?2
            THEN total ELSE 0
          END), 0) AS previousSales,

          COUNT(CASE
            WHEN createdAt >= ?1 THEN 1
          END) AS currentTransactions,

          COUNT(CASE
            WHEN createdAt < ?1 THEN 1
          END) AS previousTransactions

        FROM sales
        WHERE status = 'COMPLETED'
          AND createdAt >= ?3
          AND createdAt < ?4
      `,
      args: [
        todayStart,
        currency,
        yesterdayStart,
        tomorrowStart
      ]
    },
    {
      sql: `
        SELECT
          COUNT(*) AS total,
          COUNT(CASE WHEN stock > 0 THEN 1 END) AS active,
          COUNT(CASE
            WHEN stock > 0 AND stock <= ? THEN 1
          END) AS lowStock
        FROM products
      `,
      args: [LOW_STOCK]
    },
    {
      sql: `
        SELECT
          COUNT(*) AS total,
          COUNT(CASE
            WHEN firstSale >= ? AND firstSale < ? THEN 1
          END) AS newThisWeek
        FROM (
          SELECT MIN(createdAt) AS firstSale
          FROM sales
          WHERE status = 'COMPLETED'
            AND clientId IS NOT NULL
            AND TRIM(clientId) <> ''
          GROUP BY clientId
        )
      `,
      args: [weekStart, tomorrowStart]
    }
  ], 'read')

  const sales = salesResult?.rows[0]
  const products = productsResult?.rows[0]
  const clients = clientsResult?.rows[0]

  if (!sales || !products || !clients) {
    throw new Error('No se pudieron obtener los KPIs')
  }

  return {
    todaySales: {
      current: Number(sales.currentSales),
      previous: Number(sales.previousSales),
      currency
    },
    transactions: {
      current: Number(sales.currentTransactions),
      previous: Number(sales.previousTransactions)
    },
    activeProducts: {
      current: Number(products.active),
      total: Number(products.total),
      lowStock: Number(products.lowStock)
    },
    clients: {
      total: Number(clients.total),
      newThisWeek: Number(clients.newThisWeek)
    }
  }
}
