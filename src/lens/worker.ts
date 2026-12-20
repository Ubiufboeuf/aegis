import { parentPort } from 'node:worker_threads'
import { getStorage } from '@/config/storage'
import { keyFor } from './assets'
import { createModel } from './model'
import sharp from 'sharp'

type Entry = { id: string, productId: string, objectKey: string, sha256: string }
const storage = getStorage()
const model = await createModel(name => storage.file(keyFor(name)).bytes())
const cache = new Map<string, Float32Array>()

async function readVector (item: Entry) {
  const hash = item.sha256
  if (!/^[a-f0-9]{64}$/.test(hash) || !item.objectKey.startsWith('products/')) throw new Error('Objeto inválido')
  const hit = cache.get(hash)
  if (hit) return hit
  const file = storage.file('lens/dino-small-q8-224-v1/' + hash + '.f32')
  let value: Float32Array
  try {
    value = new Float32Array(await file.arrayBuffer())
    if (value.length !== 384 || !value.every(Number.isFinite)) throw new Error('Vector dañado')
  } catch (error) {
    if (!['NoSuchKey', 'NotFound', 'ENOENT'].includes(String((error as { code?: string }).code)) && await file.exists()) throw error
    value = await model.embed(Buffer.from(await storage.file(item.objectKey).arrayBuffer()))
    await file.write(Buffer.from(value.buffer), { type: 'application/octet-stream' })
  }
  cache.set(hash, value)
  return value
}

async function loadReferences (images: Entry[]) {
  const current = new Set(images.map(item => item.sha256))
  for (const hash of cache.keys()) if (!current.has(hash)) cache.delete(hash)
  const missing = [...new Map(images.filter(item => !cache.has(item.sha256)).map(item => [item.sha256, item])).values()]
  for (let start = 0; start < missing.length; start += 4) {
    await Promise.allSettled(missing.slice(start, start + 4).map(readVector))
  }
}

async function search (input: Uint8Array, images: Entry[]) {
  const image = Buffer.from(input)
  const meta = await sharp(image, { limitInputPixels: 3e6 }).metadata().catch(() => null)
  if (!meta || meta.format !== 'jpeg' || !meta.width || !meta.height) return { status: 400 }
  const [vector] = await Promise.all([model.embed(image), loadReferences(images)])
  const matches = new Map<string, { id: string, imageId: string, similarity: number }>()
  let failed = 0
  for (const item of images) {
    try {
      const ref = cache.get(item.sha256)
      if (!ref) { failed++; continue }
      const similarity = ref.reduce((s, v, i) => s + v * vector[i]!, 0)
      if (similarity > (matches.get(item.productId)?.similarity ?? .32)) {
        matches.set(item.productId, { id: item.productId, imageId: item.id, similarity })
      }
    } catch { failed++ }
  }
  const text = await model.text(image)
  return { status: 200, text, vector: Array.from(vector), failed, matches: [...matches.values()].sort((a,b) => b.similarity-a.similarity).slice(0, 20) }
}

parentPort!.on('message', async ({ input, images }) => {
  try {
    if (!input) {
      await loadReferences(images)
      parentPort!.postMessage({ status: 200 })
    } else parentPort!.postMessage(await search(input, images))
  }
  catch { parentPort!.postMessage({ status: 422 }) }
})
