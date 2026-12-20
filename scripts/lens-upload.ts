import { resolve } from 'node:path'
import { getStorage } from '@/config/storage'
import { assets, keyFor, verify, type Asset } from '@/lens/assets'

const directory = process.argv[2]
if (!directory) throw new Error('Indicá la ruta a public/zenith-lens/runtime de Zenith')
const storage = getStorage()
for (const name of Object.keys(assets) as Asset[]) {
  const bytes = verify(name, await Bun.file(resolve(directory, name)).bytes())
  const target = storage.file(keyFor(name))
  if (!await target.exists()) await target.write(bytes, { type: 'application/octet-stream' })
  verify(name, await target.bytes())
  console.log('Verificado en R2', name, bytes.length)
}
