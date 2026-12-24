import type { Client } from '@libsql/client'
import { CURRENCY_VALUE_IN_UYU } from '@/lib/currencies'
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

export async function getKPIsService (currency: Currency = DEFAULT_CURRENCY, client: Client = db, today = Temporal.Now.plainDateISO(TIMEZONE)) {

  const todayStart = getDayStart(today)
  const yesterdayStart = getDayStart(today.subtract({ days: 1 }))
  const tomorrowStart = getDayStart(today.add({ days: 1 }))
  const weekStart = getDayStart(
    today.subtract({ days: today.dayOfWeek - 1 })
  )

  const days = Array.from({ length: 31 }, (_, i) => {
    const date = today.subtract({ days: 30 - i })
    return { date: date.toString(), start: getDayStart(date), end: getDayStart(date.add({ days: 1 })) }
  })
  const periods = {
    seven: 7, week: today.dayOfWeek, thirty: 30, month: today.day
  }
  const ranges = Object.entries(periods).map(([period, count]) => ({
    period, start: getDayStart(today.subtract({ days: count - 1 }))
  }))

  const rate = (column: string) => `CASE ${column}
    WHEN 'USD' THEN ${CURRENCY_VALUE_IN_UYU.USD}
    WHEN 'EUR' THEN ${CURRENCY_VALUE_IN_UYU.EUR}
    ELSE 1 END`
  const saleRate = `COALESCE(s.exchangeRate, ${rate('s.currency')})`

  const [salesResult, productsResult, clientsResult, daily, inventory, ranking] = await client.batch([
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
          COUNT(CASE WHEN stock <= 0 THEN 1 END) AS critical,
          COUNT(CASE WHEN stock > 0 THEN 1 END) AS active,
          COUNT(CASE
            WHEN stock <= ? THEN 1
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
            AND createdAt < ?2
            AND clientId IS NOT NULL
            AND TRIM(clientId) <> ''
          GROUP BY TRIM(clientId)
        )
      `,
      args: [weekStart, tomorrowStart]
    },
    {
      sql: `
        SELECT d.value ->> '$.date' AS day, s.currency, SUM(s.total) AS amount,
               SUM(ROUND(s.total * ${saleRate})) AS uyu, COUNT(*) AS operations
        FROM json_each(?) d JOIN sales s
          ON s.createdAt >= (d.value ->> '$.start') AND s.createdAt < (d.value ->> '$.end')
        WHERE s.status = 'COMPLETED'
        GROUP BY day, s.currency`,
      args: [JSON.stringify(days)]
    },
    {
      sql: `SELECT id, title, category, stock FROM products WHERE stock <= ?
            ORDER BY stock, title, id`,
      args: [LOW_STOCK]
    },
    {
      sql: `
        WITH lines AS (
          SELECT s.id, s.createdAt, d.productId, d.quantity,
                 ROUND(s.total * ${saleRate}) AS total,
                 d.quantity * d.unitPriceAtMoment * (1 - d.discount / 100.0)
                   * CASE WHEN d.currency = s.currency THEN ${saleRate} ELSE ${rate('d.currency')} END AS weight
          FROM sales s JOIN saleDetails d ON d.saleId = s.id
          WHERE s.status = 'COMPLETED' AND s.createdAt >= ? AND s.createdAt < ?
        ), allocated AS (
          SELECT *, COALESCE(total * weight / NULLIF(SUM(weight) OVER (PARTITION BY id), 0), 0) AS revenue
          FROM lines
        ), amounts AS (
          SELECT r.value ->> '$.period' AS period, productId,
                 SUM(quantity) AS units, ROUND(SUM(revenue)) AS revenueUYU
          FROM allocated JOIN json_each(?) r ON createdAt >= (r.value ->> '$.start')
          GROUP BY period, productId
        ), ranked AS (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY period ORDER BY revenueUYU DESC, units DESC, productId) AS position,
                 ROW_NUMBER() OVER (PARTITION BY period ORDER BY units DESC, revenueUYU DESC, productId) AS unitPosition
          FROM amounts
        )
        SELECT period, p.id, p.title, units, revenueUYU, position, unitPosition FROM ranked JOIN products p ON p.id = productId
        WHERE position <= 5 OR unitPosition <= 5 ORDER BY period, position`,
      args: [days[0]!.start, tomorrowStart, JSON.stringify(ranges)]
    }
  ], 'read')

  const sales = salesResult?.rows[0]
  const products = productsResult?.rows[0]
  const clients = clientsResult?.rows[0]

  if (!sales || !products || !clients || !daily || !inventory || !ranking) {
    throw new Error('No se pudieron obtener los KPIs')
  }

  return {
    periods,
    dates: days.map(day => day.date),
    daily: daily.rows,
    inventory: inventory.rows,
    ranking: ranking.rows.filter(row => Number(row.position) <= 5),
    unitRanking: ranking.rows
      .filter(row => Number(row.unitPosition) <= 5)
      .sort((a, b) => Number(a.unitPosition) - Number(b.unitPosition)),
    critical: Number(products.critical),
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
