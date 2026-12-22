import type { Client } from '@libsql/client'

export const SYNC_RESOURCES = ['products', 'sales'] as const
export type SyncResource = typeof SYNC_RESOURCES[number]

export interface SyncHead {
  version: 1
  epoch: string
  revisions: Record<SyncResource, number>
}

// One indexed query returns a consistent generation and high-water mark for
// each projection, regardless of the amount of rows or connected clients.
export async function readSyncHead (db: Client): Promise<SyncHead> {
  const result = await db.execute(`
    SELECT epoch,
      ${SYNC_RESOURCES.map(resource => `(SELECT COALESCE(MAX(revision), 0) FROM syncChanges WHERE resource = '${resource}') AS ${resource}`).join(', ')}
    FROM syncMeta WHERE id = 1
  `)
  const row = result.rows[0]
  if (!row?.epoch) throw new Error('Sync requiere la migración')
  const revisions = Object.fromEntries(SYNC_RESOURCES.map(resource => [resource, Number(row[resource])])) as SyncHead['revisions']
  if (Object.values(revisions).some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error('Revisión Sync inválida')
  return { version: 1, epoch: String(row.epoch), revisions }
}

export function sameHead (a: SyncHead | undefined, b: SyncHead) {
  return a?.epoch === b.epoch && SYNC_RESOURCES.every(resource => a.revisions[resource] === b.revisions[resource])
}
