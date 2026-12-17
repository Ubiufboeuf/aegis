import { S3Client } from 'bun'
import { R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } from '@/lib/constants/envConstants'

let storage: S3Client | undefined

export function getStorage (): S3Client {
  if (storage) return storage

  if (!R2_BUCKET || !R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw new Error('Falta configurar el almacenamiento R2')
  }

  storage = new S3Client({
    bucket: R2_BUCKET,
    endpoint: R2_ENDPOINT,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    region: 'auto'
  })

  return storage
}
