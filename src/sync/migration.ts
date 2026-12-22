import type { Client, InStatement } from '@libsql/client'

const tracked = [
  { table: 'products', resource: 'products', key: 'id' },
  { table: 'productCodes', resource: 'products', key: 'productId' },
  { table: 'productImages', resource: 'products', key: 'productId' },
  { table: 'sales', resource: 'sales', key: 'id' },
  { table: 'salePayments', resource: 'sales', key: 'saleId' }
] as const

// A single revision per entity (including deleted entities). Updating an entity
// moves it to the end of the feed. Triggers run inside the business transaction.
function triggerStatements (): string[] {
  return tracked.flatMap(({ table, resource, key }) => {
    function touch (row: 'OLD' | 'NEW', condition = '1') {
      return `
        DELETE FROM syncChanges WHERE resource = '${resource}' AND entityId = ${row}.${key} AND ${condition};
        INSERT INTO syncChanges (resource, entityId)
          SELECT '${resource}', ${row}.${key} WHERE ${condition};
      `
    }

    return [
      `CREATE TRIGGER IF NOT EXISTS sync_${table}_insert AFTER INSERT ON ${table} BEGIN ${touch('NEW')} END`,
      `CREATE TRIGGER IF NOT EXISTS sync_${table}_delete AFTER DELETE ON ${table} BEGIN ${touch('OLD')} END`,
      `CREATE TRIGGER IF NOT EXISTS sync_${table}_update AFTER UPDATE ON ${table} BEGIN
        ${touch('OLD', `OLD.${key} IS NOT NEW.${key}`)}
        ${touch('NEW')}
      END`
    ]
  })
}

export async function migrateSync (db: Client, reset = false) {
  const tx = await db.transaction('write')
  try {
    await tx.batch([
      'CREATE TABLE IF NOT EXISTS syncMeta (id INTEGER PRIMARY KEY CHECK (id = 1), epoch TEXT NOT NULL)',
      `CREATE TABLE IF NOT EXISTS syncChanges (
        revision INTEGER PRIMARY KEY AUTOINCREMENT,
        resource TEXT NOT NULL CHECK (resource IN ('products', 'sales')),
        entityId TEXT NOT NULL,
        UNIQUE (resource, entityId)
      )`,
      'CREATE INDEX IF NOT EXISTS sync_resource_revision ON syncChanges (resource, revision)',
      ...triggerStatements()
    ])
    const existing = await tx.execute('SELECT epoch FROM syncMeta WHERE id = 1')
    if (!existing.rows.length || reset) {
      const statements: InStatement[] = [
        'DELETE FROM syncChanges',
        { sql: 'INSERT OR REPLACE INTO syncMeta (id, epoch) VALUES (1, ?)', args: [crypto.randomUUID()] },
        "INSERT INTO syncChanges (resource, entityId) SELECT 'products', id FROM products",
        "INSERT INTO syncChanges (resource, entityId) SELECT 'sales', id FROM sales"
      ]
      await tx.batch(statements)
    }
    await tx.commit()
  } catch (error) {
    if (!tx.closed) await tx.rollback()
    throw error
  } finally {
    tx.close()
  }
}
