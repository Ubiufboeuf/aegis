import { Worker } from 'node:worker_threads'
import { raw, Router } from 'express'
import { db } from '@/config/db'

export const lensRouter = Router()
let worker: Worker | undefined
let busy = false
let expires = 0
let images: unknown[] = []

function run (input?: Buffer) {
  return new Promise<{ status: number }>((resolve, reject) => {
    const current = worker ??= new Worker(new URL('./worker.ts', import.meta.url))
    const timer = setTimeout(fail, 60000)
    function clean () {
      clearTimeout(timer)
      current.off('exit', fail)
      current.off('error', fail)
      current.off('message', done)
    }
    function fail (error?: unknown) {
      console.error('[Lens] Worker:', error)
      clean()
      worker = undefined
      void current.terminate()
      reject(new Error('Lens no disponible'))
    }
    function done (data: { status: number }) {
      clean()
      resolve(data)
    }
    current.once('error', fail)
    current.once('exit', fail)
    current.once('message', done)
    current.postMessage({ input: input ? Uint8Array.from(input) : undefined, images })
  })
}

let warming: Promise<void> | undefined
async function refreshImages () {
    if (Date.now() >= expires) {
      const rows = await db.execute('SELECT id, productId, objectKey, sha256 FROM productImages')
      images = rows.rows.map(({ id, productId, objectKey, sha256 }) => ({ id, productId, objectKey, sha256 }))
      expires = Date.now() + 30000
    }
}

export function prepareLens () {
  if (warming || busy) return
  warming = refreshImages().then(() => run()).then(() => {}).catch((error) => {
    console.error('[Lens] Precarga:', error)
    console.warn('Lens no pudo precargar las referencias. Se reintentará al buscar.')
  }).finally(() => { warming = undefined })
}

lensRouter.post('/search', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  if (!req.is('image/jpeg')) return res.sendStatus(415)
  if (req.headers.origin && !res.hasHeader('Access-Control-Allow-Origin')) return res.sendStatus(403)
  if (busy) return res.sendStatus(429)
  next()
}, raw({ type: 'image/jpeg', limit: '3mb', inflate: false }), async (req, res) => {
  if (busy) return res.sendStatus(429)
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400)
  busy = true
  try {
    if (warming) await warming
    await refreshImages()
    const result = await run(req.body)
    res.status(result.status).json(result)
  } catch {
    res.sendStatus(503)
  } finally {
    busy = false
  }
})
