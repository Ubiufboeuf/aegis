import { getStorage } from '@/config/storage'

const storage = getStorage()
const key = `tests/${crypto.randomUUID()}.txt`
const content = 'Aegis + Cloudflare R2'
const file = storage.file(key)

try {
  await file.write(content, { type: 'text/plain' })
  console.log('Subida correcta')

  if (!await file.exists()) {
    throw new Error('El archivo no existe')
  }

  if (await file.text() !== content) {
    throw new Error('El contenido no coincide')
  }

  console.log('Lectura correcta')
} finally {
  await file.delete()
}

if (await file.exists()) {
  throw new Error('El archivo no fue eliminado')
}

console.log('Eliminación correcta')
console.log('Almacenamiento R2 operativo')
