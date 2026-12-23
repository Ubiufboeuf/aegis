import type { Client } from '@libsql/client'

export async function ensurePackages (client: Client) {
  const tx = await client.transaction('write')
  try {
    await tx.batch([
      `CREATE TABLE IF NOT EXISTS packageLinks (
        productId TEXT PRIMARY KEY REFERENCES products(id),
        boxId TEXT NOT NULL UNIQUE REFERENCES products(id),
        size INTEGER NOT NULL CHECK(size BETWEEN 2 AND 1000000),
        policy TEXT NOT NULL CHECK(policy IN ('inherit','auto','manual')),
        revision INTEGER NOT NULL DEFAULT 1, CHECK(productId <> boxId)
      )`,
      `CREATE TABLE IF NOT EXISTS packageMovements (
        id INTEGER PRIMARY KEY, productId TEXT NOT NULL, saleId TEXT,
        kind TEXT NOT NULL, size INTEGER NOT NULL, beforeBoxes INTEGER NOT NULL,
        afterBoxes INTEGER NOT NULL, sold INTEGER NOT NULL, opened INTEGER NOT NULL,
        stock REAL NOT NULL, createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(saleId, productId)
      )`,
      'CREATE INDEX IF NOT EXISTS packageHistory ON packageMovements(productId, id)'
    ])
    const legacy = await tx.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='productPackages'")
    if (legacy.rows.length) {
      const { rows } = await tx.execute('SELECT * FROM productPackages')
      for (const row of rows) {
        const box = crypto.randomUUID()
        const size = Number(row.size)
        const boxes = Number(row.boxes)
        const id = String(row.productId)
        await tx.batch([
          { sql: `INSERT INTO products(id,title,subtitle,provider,brand,category,costPrice,costCurrency,salePrice,saleCurrency,stock)
            SELECT ?,title || ' BULK ×' || CAST(? AS INTEGER),subtitle,provider,brand,category,costPrice*?,costCurrency,salePrice*?,saleCurrency,?
            FROM products WHERE id=?`, args: [box,size,size,size,boxes,id] },
          { sql: "INSERT INTO productCodes(id,productId,code,type,isMain) VALUES(?,?,?,'MAIN',1)",
            args: [crypto.randomUUID(),box,'BULK-'+box.slice(0,8).toUpperCase()] },
          { sql: 'INSERT INTO packageLinks(productId,boxId,size,policy) VALUES(?,?,?,?)', args: [id,box,size,String(row.policy)] },
          { sql: 'UPDATE products SET stock=stock-? WHERE id=?', args: [size*boxes,id] },
          { sql: `INSERT INTO packageMovements(productId,kind,size,beforeBoxes,afterBoxes,sold,opened,stock)
            SELECT id,'migration',?,?,?,?,0,stock FROM products WHERE id=?`, args: [size,boxes,boxes,0,id] }
        ])
      }
      await tx.execute('ALTER TABLE productPackages RENAME TO productPackagesLegacy')
    }
    await tx.commit()
  } finally {
    if (!tx.closed) await tx.rollback()
  }
}
