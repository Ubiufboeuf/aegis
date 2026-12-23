import { expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { io as connect, type Socket } from 'socket.io-client'
import { link } from '@/controllers/link/linkController'
import { attachSyncRealtime } from '@/sync/realtime'
import { notifySyncCommit } from '@/sync/commits'
import type { SyncHead } from '@/sync/head'

const origin = 'https://localhost:4321'
const delay = (time: number) => new Promise(resolve => setTimeout(resolve, time))

async function until (condition: () => boolean, timeout = 2000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('Tiempo de espera agotado')
    await delay(5)
  }
}

async function fixture (run: (context: {
  socket: (namespace?: string, transport?: 'websocket' | 'polling', originOverride?: string) => Socket
  head: SyncHead
  reads: () => number
  fail: (value: boolean) => void
}) => Promise<void>, pollMs = 1000) {
  const server = createServer()
  const io = link({ server, acceptedOrigins: [origin] })
  const head: SyncHead = { version: 1, epoch: crypto.randomUUID(), revisions: { products: 1, sales: 0 } }
  let reads = 0
  let fails = false
  const publisher = attachSyncRealtime(io, {
    debounceMs: 20, pollMs,
    readHead: async () => {
      reads++
      if (fails) throw new Error('Sin DB')
      return structuredClone(head)
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Puerto no disponible')
  const sockets: Socket[] = []
  function socket (namespace = '/sync-v1', transport: 'websocket' | 'polling' = 'websocket', originOverride = origin) {
    const client = connect('http://127.0.0.1:' + (address as { port: number }).port + namespace, {
      transports: [transport], extraHeaders: { Origin: originOverride },
      autoConnect: false, reconnection: false, forceNew: true
    })
    sockets.push(client)
    return client
  }

  try { await run({ socket, head, reads: () => reads, fail: value => { fails = value } }) }
  finally {
    publisher.close()
    for (const client of sockets) client.disconnect()
    await io.close()
  }
}

test('a burst of commits broadcasts one shared watermark; Link is isolated', () => fixture(async ({ socket, head, reads }) => {
  const a = socket(), b = socket(), linkSocket = socket('/')
  const receivedA: SyncHead[] = [], receivedB: SyncHead[] = []
  let linkEvents = 0
  a.on('sync:head', event => receivedA.push(event))
  b.on('sync:head', event => receivedB.push(event))
  linkSocket.on('sync:head', () => linkEvents++)
  a.connect(); b.connect(); linkSocket.connect()
  await until(() => receivedA.length === 1 && receivedB.length === 1 && linkSocket.connected)
  expect(reads()).toBe(1)
  head.revisions.products = 15
  head.revisions.sales = 16
  for (let i = 0; i < 30; i++) notifySyncCommit()
  await until(() => receivedA.length === 2 && receivedB.length === 2)
  expect(receivedA[1]).toEqual(head)
  expect(receivedA[1]).toEqual(receivedB[1])
  expect(reads()).toBe(2)
  expect(linkEvents).toBe(0)
  notifySyncCommit()
  await until(() => reads() === 3)
  await delay(30)
  expect(receivedA).toHaveLength(2)
  expect(receivedB).toHaveLength(2)
}))

test('poll checks external changes only while subscribed and recovers after DB errors', () => fixture(async ({ socket, head, reads, fail }) => {
  await delay(60)
  expect(reads()).toBe(0)
  const a = socket()
  const received: SyncHead[] = []
  let errors = 0
  a.on('sync:head', event => received.push(event))
  a.on('sync:unavailable', () => errors++)
  a.connect()
  await until(() => received.length === 1)
  head.revisions.sales = 3
  // No local signal, as when another Railway replica writes.
  await until(() => received.length === 2)
  expect(received[1]?.revisions.sales).toBe(3)
  fail(true)
  await until(() => errors === 1)
  await delay(80)
  expect(errors).toBe(1)
  fail(false)
  await until(() => received.length === 3)
  expect(received[2]).toEqual(head)
  a.disconnect()
  await delay(50)
  const idleReads = reads()
  await delay(100)
  expect(reads()).toBe(idleReads)
  head.revisions.products = 7
  const b = socket()
  let reconnected: SyncHead | undefined
  b.on('sync:head', event => { reconnected = event })
  b.connect()
  await until(() => reconnected !== undefined)
  expect(reconnected).toEqual(head)
}, 40))

test('Sync push works over long polling when WebSocket is unavailable and rejects unknown origins', () => fixture(async ({ socket, head }) => {
  const a = socket('/sync-v1', 'polling'), b = socket()
  const denied = socket('/sync-v1', 'polling', 'https://untrusted.example')
  const receivedA: SyncHead[] = [], receivedB: SyncHead[] = []
  let rejected = false
  a.on('sync:head', event => receivedA.push(event))
  b.on('sync:head', event => receivedB.push(event))
  denied.on('connect_error', () => { rejected = true })
  a.connect(); b.connect(); denied.connect()
  await until(() => receivedA.length === 1 && receivedB.length === 1 && rejected)
  expect(a.io.engine.transport.name).toBe('polling')
  expect(denied.connected).toBe(false)
  head.revisions.products = 5
  head.revisions.sales = 6
  notifySyncCommit()
  await until(() => receivedA.length === 2 && receivedB.length === 2)
  expect(receivedA[1]).toEqual(head)
  expect(receivedB[1]).toEqual(head)
}, 30000))
