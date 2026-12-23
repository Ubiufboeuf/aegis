import type { Transaction } from '@libsql/client'
import { z } from 'zod'
import { db } from '@/config/db'
import { HttpError } from '@/errors/HttpError'
import { notifySyncCommit } from '@/sync/commits'
import type { SalePayload } from '@/types/salesTypes'

const revision = z.int().nonnegative()
export const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('configure'), revision, boxId: z.uuid(), size: z.int().min(2).max(1000000),
    policy: z.enum(['inherit','auto','manual']) }),
  z.object({ action: z.literal('open'), revision, count: z.int().positive() })
])

export const packagesQuery = `SELECT l.*, u.stock, b.stock AS boxes, u.title AS unitTitle, b.title AS boxTitle
  FROM packageLinks l JOIN products u ON u.id=l.productId JOIN products b ON b.id=l.boxId`

function transfer (id: string, boxId: string, size: number, count: number, saleId: string | null) {
  return [[boxId, -count], [id, size * count]].flatMap(([product, delta]) => [
    { sql: `INSERT INTO stockMovements(id,productId,saleId,type,quantityDelta,stockBefore,stockAfter,createdAt)
        SELECT ?,id,?,'BOX_OPEN',?,stock,stock+?,? FROM products WHERE id=?`,
      args: [crypto.randomUUID(), saleId, delta!, delta!, new Date().toISOString(), product!], expectedRowsAffected: 1 },
    { sql: 'UPDATE products SET stock=stock+? WHERE id=?', args: [delta!,product!], expectedRowsAffected: 1 }
  ])
}

function record (id: string, box: string, size: number, before: number, sold: number, opened: number, kind: string, saleId: string | null) {
  return { sql: `INSERT INTO packageMovements(productId,saleId,kind,size,beforeBoxes,afterBoxes,sold,opened,stock)
    SELECT u.id,?,?,?,?,b.stock,?,?,u.stock FROM products u JOIN products b ON b.id=? WHERE u.id=?`,
    args: [saleId,kind,size,before,sold,opened,box,id], expectedRowsAffected: 1 }
}

export async function changePackages (id: string, change: z.infer<typeof changeSchema>) {
  const tx = await db.transaction('write')
  try {
    const { rows: [row] } = await tx.execute({ sql: packagesQuery+' WHERE l.productId=?', args: [id] })
    if (Number(row?.revision ?? 0) !== change.revision) throw new HttpError('El inventario cambió. Actualizá la ficha.', null, 409)
    if (change.action === 'configure') {
      const { boxId, size, policy } = change
      const products = await tx.execute({ sql: 'SELECT id, stock FROM products WHERE id IN (?,?)', args: [id,boxId] })
      if (products.rows.length !== 2) throw new HttpError('Seleccioná dos productos distintos.', null, 400)
      const conflict = await tx.execute({ sql: 'SELECT 1 FROM packageLinks WHERE productId<>? AND (boxId IN (?,?) OR productId=?)', args: [id,id,boxId,boxId] })
      if (conflict.rows.length) throw new HttpError('Uno de los productos ya tiene otra vinculación.', null, 409)
      const before = Number(products.rows.find(p => p.id === boxId)?.stock)
      await tx.batch([
        { sql: `INSERT INTO packageLinks(productId,boxId,size,policy) VALUES(?,?,?,?)
          ON CONFLICT(productId) DO UPDATE SET boxId=excluded.boxId,size=excluded.size,policy=excluded.policy,revision=revision+1`,
          args: [id,boxId,size,policy] },
        record(id,boxId,size,before,0,0,'configure',null),
        { sql: 'UPDATE products SET stock=stock WHERE id IN (?,?)', args: [id,boxId] }
      ])
    } else {
      if (!row || change.count > Number(row.boxes)) throw new HttpError('No hay suficientes cajas para esa apertura manual.', null, 400)
      const box = String(row.boxId)
      const size = Number(row.size)
      const statements = [
        ...transfer(id,box,size,change.count,null),
        record(id,box,size,Number(row.boxes),0,change.count,'open',null),
        { sql: 'UPDATE packageLinks SET revision=revision+1 WHERE productId=?', args: [id] }
      ]
      const results = await tx.batch(statements)
      if (results.some(result => result.rowsAffected !== 1)) throw new Error('Apertura incompleta')
    }
    await tx.commit()
    notifySyncCommit()
  } finally {
    if (!tx.closed) await tx.rollback()
  }
}

export async function salePackageStatements (tx: Transaction, payload: SalePayload, saleId: string) {
  const totals = new Map<string, number>()
  for (const line of payload.details) totals.set(line.productId,(totals.get(line.productId) ?? 0) + line.quantity)
  const ids = [...totals.keys()]
  const marks = ids.map(() => '?').join(',')
  const { rows } = await tx.execute({ sql: packagesQuery + ` WHERE l.productId IN (${marks}) OR l.boxId IN (${marks})`, args: [...ids,...ids] })
  const before = []
  const after = []
  for (const row of rows) {
    const id = String(row.productId)
    const box = String(row.boxId)
    const units = totals.get(id) ?? 0
    const sold = totals.get(box) ?? 0
    const size = Number(row.size)
    const boxes = Number(row.boxes)
    const automatic = row.policy === 'inherit' ? payload.autoOpenBoxes !== false : row.policy === 'auto'
    const available = Math.max(0, Math.floor(boxes - sold))
    const needed = Math.max(0, Math.ceil((units - Number(row.stock)) / size))
    const opened = automatic && units > 0 ? Math.min(available,needed) : 0
    if (opened) before.push(...transfer(id,box,size,opened,saleId))
    after.push(record(id,box,size,boxes,sold,opened,'sale',saleId),
      { sql: 'UPDATE packageLinks SET revision=revision+1 WHERE productId=?', args: [id], expectedRowsAffected: 1 })
  }
  return { before, after }
}
