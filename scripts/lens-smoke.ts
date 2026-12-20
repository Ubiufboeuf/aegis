import { Database } from 'bun:sqlite'
import sharp from 'sharp'
import express from 'express'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { keyFor } from '@/lens/assets'

const root = process.argv[2]
if (!root) throw new Error('Indicá el directorio local con los modelos')
const image = await sharp(Buffer.from('<svg width="500" height="150"><rect width="100%" height="100%" fill="white"/><text x="30" y="90" font-size="42">Kingston NV3 2TB</text></svg>')).jpeg().toBuffer()
const files = new Map<string,Uint8Array>([['products/item.jpg', image]])
for (const name of ['dinov2-small.onnx','eng.traineddata.gz'] as const) {
  files.set(keyFor(name), await Bun.file(resolve(root, name)).bytes())
}
const tmp = mkdtempSync(join(tmpdir(), 'lens-test-'))
try {
  let writes = 0
  const storage = Bun.serve({ port:0, hostname:'127.0.0.1', async fetch (req) {
    const key = new URL(req.url).pathname.replace(/^\/test\//, '')
    if (req.method === 'PUT') { files.set(key, await req.bytes()); writes++ }
    const value = files.get(key)
    return value ? new Response(Buffer.from(value),{ headers: { 'Content-Length': String(value.length) } }) : new Response(null, { status:404 })
  } })
  const path = join(tmp, 'catalog.db')
  Object.assign(process.env, { DB:'local', LOCAL_DATABASE_URL:'file:'+path, R2_BUCKET:'test', R2_ENDPOINT:'http://127.0.0.1:'+storage.port, R2_ACCESS_KEY_ID:'dummy', R2_SECRET_ACCESS_KEY:'dummy' })
  const db = new Database(path)
  db.exec('CREATE TABLE products(id TEXT); CREATE TABLE productImages(id TEXT,productId TEXT,objectKey TEXT,sha256 TEXT)')
  db.prepare('INSERT INTO productImages VALUES(?,?,?,?)').run('img','prod','products/item.jpg',createHash('sha256').update(image).digest('hex'))
  db.close()
  await (await import('@/config/db')).connectToDB()
  const app = express()
  app.use('/lens',(await import('@/lens/router')).lensRouter)
  const server = app.listen(0,'127.0.0.1')
  await new Promise<void>(resolve => server.once('listening',resolve))
  const address = server.address()
  assert(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:'+address.port+'/lens/search'
  for (let i=0;i<2;i++) {
    const before = performance.now()
    const response = await fetch(url, { method:'POST', headers:{'Content-Type':'image/jpeg'},body:image })
    console.log("POST /lens/search", Math.round(performance.now()-before), "ms")
    assert.equal(response.status,200)
    const data = await response.json() as { text:string, vector:number[], matches:{id:string}[] }
    assert.equal(data.vector.length,384)
    assert.equal(data.matches[0]?.id,'prod')
    assert.match(data.text,/Kingston NV3 2TB/i)
    assert.equal(writes,1)
  }
  assert.equal((await fetch(url,{method:'POST',body:'invalid'})).status,415)
  assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:'invalid'})).status,400)
  console.log('Lens OK · OCR, 384 valores, coincidencia, caché y rechazo de entradas inválidas')
} catch (error) { console.error(error); process.exitCode=1 }
finally { rmSync(tmp,{recursive:true,force:true}) }
process.exit(process.exitCode || 0)
