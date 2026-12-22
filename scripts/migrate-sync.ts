import { connectToDB, db } from '@/config/db'
import { migrateSync } from '@/sync/migration'

await connectToDB()
try {
  await migrateSync(db, process.argv.includes('--reset'))
  console.log('Zenith Sync: migración completada')
} finally {
  db.close()
}
