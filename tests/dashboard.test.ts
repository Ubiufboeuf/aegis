import { test, expect } from 'bun:test'
import { createClient } from '@libsql/client'
import { Temporal } from 'temporal-polyfill'
import { getKPIsService } from '@/services/dashboard/kpisService'

test('Dashboard en Montevideo, límites, monedas y stock', async () => {
  const client = createClient({ url: ':memory:' })
  try {
    await client.executeMultiple(`
      CREATE TABLE products(id TEXT, title TEXT, category TEXT DEFAULT '', stock REAL);
      CREATE TABLE sales(id TEXT, createdAt TEXT, currency TEXT, total INTEGER, status TEXT, clientId TEXT, exchangeRate REAL);
      CREATE TABLE saleDetails(saleId TEXT, productId TEXT, quantity REAL, currency TEXT, unitPriceAtMoment INTEGER, discount INTEGER);
      INSERT INTO products(id,title,stock) VALUES ('p','Producto',-1),('b','B',3),('c','C',4);
    `)
    const date = Temporal.PlainDate.from('2026-12-23')
    const empty = await getKPIsService('UYU', client, date)
    expect(empty.daily).toHaveLength(0)
    expect(empty.activeProducts).toEqual({current: 2,total: 3,lowStock: 2})
    expect(empty.critical).toBe(1)
    await client.executeMultiple(`
      INSERT INTO sales(id,createdAt,currency,total,status,clientId) VALUES
      ('1','2026-12-23T02:59:59.999Z','UYU',50,'COMPLETED','x'),
      ('2','2026-12-23T03:00:00Z','UYU',100,'COMPLETED','x'),
      ('3','2026-12-24T02:59:59Z','USD',300,'COMPLETED',NULL),
      ('4','2026-12-24T03:00:00Z','UYU',90,'COMPLETED','y'),
      ('5','2026-12-23T10:00:00Z','UYU',90,'CANCELLED','z'),
      ('6','2026-12-01T03:00:00Z','UYU',25,'COMPLETED',' '),
      ('7','2026-11-24T03:00:00Z','UYU',25,'COMPLETED',NULL),
      ('8','2026-12-17T03:00:00Z','UYU',25,'COMPLETED',NULL);
      UPDATE sales SET exchangeRate=40 WHERE currency='USD';
      INSERT INTO saleDetails SELECT id,'p',0.5,currency,200,10 FROM sales;
    `)
    const result = await getKPIsService('UYU', client, date)
    expect(result.todaySales).toEqual({current:100,previous:50,currency:'UYU'})
    expect(result.transactions).toEqual({current:2,previous:1})
    expect(result.clients).toEqual({total:1,newThisWeek:1})
    expect(result.periods).toEqual({seven:7,week:3,thirty:30,month:23})
    expect(Object.fromEntries(result.ranking.map(row => [row.period,row.units]))).toEqual({
      week:1.5,seven:2,month:2.5,thirty:3
    })
    expect(result.ranking.find(row => row.period === 'week')?.revenueUYU).toBe(12150)
    expect(result.daily.filter(row => row.day === '2026-12-23')).toHaveLength(2)
    // El líder por ingresos debe quedar fuera de los cinco primeros por cantidad.
    await client.executeMultiple(`
      DELETE FROM saleDetails;
      DELETE FROM sales;
      INSERT INTO products(id,title,stock) VALUES ('d','D',0),('e','E',0),('f','F',0);
      INSERT INTO sales VALUES ('sale','2026-12-23T15:00:00Z','UYU',551400,'COMPLETED',NULL,1);
      INSERT INTO saleDetails VALUES
        ('sale','p',1,'UYU',500000,0),
        ('sale','b',5,'UYU',10000,0),
        ('sale','c',4,'UYU',100,0),
        ('sale','d',4,'UYU',100,0),
        ('sale','e',3,'UYU',100,0),
        ('sale','f',3,'UYU',100,0);
    `)
    const ranked = await getKPIsService('UYU', client, date)
    for (const period of Object.keys(ranked.periods)) {
      const units = ranked.unitRanking.filter(row => row.period === period)
      const income = ranked.ranking.filter(row => row.period === period)
      expect(units.map(row => row.id)).toEqual(['b','c','d','e','f'])
      expect(income.map(row => row.id)).toEqual(['p','b','c','d','e'])
      expect(income[0]?.revenueUYU).toBe(500000)
      expect(units[0]?.units).toBe(5)
    }
  } finally {
    client.close()
  }
})
