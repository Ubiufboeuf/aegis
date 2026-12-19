import { expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { io as client, type Socket } from 'socket.io-client'
import { link } from '../src/controllers/link/linkController'

const origin = 'https://localhost:4321'

async function withServer (run: (host: Socket, guest: Socket, other: Socket) => Promise<void>, invitationTTL?: number) {
  const server = createServer()
  const io = link({ server, acceptedOrigins: [origin], invitationTTL })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Puerto no disponible')

  const connect = () => client(`http://127.0.0.1:${address.port}`, {
    extraHeaders: { Origin: origin },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true
  })
  const sockets = [connect(), connect(), connect()] as const
  try {
    await Promise.all(sockets.map((socket) => new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })))
    await run(...sockets)
  } finally {
    for (const socket of sockets) socket.disconnect()
    await io.close()
  }
}

function send (socket: Socket, event: string, value?: string) {
  return socket.timeout(1500).emitWithAck('link:' + event, value)
}

test('Renovar invalida el PIN y el QR. Solo puede entrar un huésped.', () => withServer(async (host, guest, other) => {
  await send(host, 'create')
  const old = (await send(host, 'invite')).invitation
  const { code, token } = (await send(host, 'invite')).invitation
  expect(code).toMatch(/^\d{6}$/)
  expect((await send(guest, 'join', old.code)).error).toBeTruthy()
  expect((await send(guest, 'join', old.token)).error).toBeTruthy()

  const results = await Promise.all([send(guest, 'join', code), send(other, 'join', token)])
  expect(results.filter((result) => !result.error)).toHaveLength(1)
  expect((await send(host, 'invite')).error).toBeTruthy()
  await send(guest, 'leave')
  await send(other, 'leave')
  expect((await send(guest, 'join', code)).error).toBeTruthy()
  expect((await send(other, 'join', token)).error).toBeTruthy()
}))

test('La señal se confirma desde el par y cerrar el anfitrión libera al huésped', () => withServer(async (host, guest, other) => {
  let id = ''
  host.on('link:state', (state) => { id = state?.session.id })
  await send(host, 'create')
  const { token } = (await send(host, 'invite')).invitation
  expect(await send(guest, 'join', token)).toEqual({})
  expect((await send(guest, 'invite')).error).toBeTruthy()
  expect((await send(other, 'ping', id)).error).toBeTruthy()
  guest.once('link:ping', (sessionId, reply) => reply(sessionId === id))
  expect(await send(host, 'ping', id)).toEqual({})
  host.once('link:ping', (_, reply) => reply(false))
  expect((await send(guest, 'ping', id)).error).toBeTruthy()
  const closed = new Promise((resolve) => guest.once('link:state', resolve))
  host.disconnect()
  expect(await closed).toBeNull()
  expect(await send(guest, 'create')).toEqual({})
}))

test('Aegis rechaza invitaciones vencidas aunque la pantalla siga abierta', () => withServer(async (host, guest) => {
  await send(host, 'create')
  const { code, token, ttlMs } = (await send(host, 'invite')).invitation
  await Bun.sleep(ttlMs + 10)
  expect((await send(guest, 'join', token)).error).toBeTruthy()
  expect((await send(guest, 'join', code)).error).toBeTruthy()
}, 20))

test('Link limita el destino y las acciones al huésped de la venta', () => withServer(async (host, guest, other) => {
  let hostId = ''
  let guestId = ''
  guest.on('link:state', (state) => {
    if (!state) return
    hostId = state.session.hostId
    guestId = state.device.id
  })
  await send(host, 'create')
  const { code } = (await send(host, 'invite')).invitation
  await send(guest, 'join', code)

  const data = { draftId: crypto.randomUUID(), revision: 0, code: '0123' }
  const command = { event: 'product:scan', data }
  const request = (socket: Socket, payload: unknown, target = hostId) =>
    socket.timeout(1500).emitWithAck('link:action', target, payload)

  let calls = 0
  host.on('link:action', (from, action, reply) => {
    calls++
    expect(from).toBe(guestId)
    expect(action).toEqual(command)
    reply({ value: 'Agregado' })
  })
  expect((await request(other, command)).error).toBeTruthy()
  expect((await request(host, command)).error).toBeTruthy()
  expect((await request(guest, command, crypto.randomUUID())).error).toBeTruthy()
  expect((await request(guest, { event: 'sale:checkout', data })).error).toBeTruthy()
  expect((await request(guest, { ...command, data: { ...data, price: 0 } })).error).toBeTruthy()
  expect(calls).toBe(0)
  expect(await request(guest, command)).toEqual({ value: 'Agregado' })
  expect(calls).toBe(1)
  await send(guest, 'leave')
  expect((await request(guest, command)).error).toBeTruthy()
  expect(calls).toBe(1)
}))

test('Solo el anfitrión publica el resumen y se descartan campos ajenos a la venta', () => withServer(async (host, guest, other) => {
  let guestId = ''
  guest.on('link:state', (state) => { guestId = state.device.id })
  await send(host, 'create')
  const { token } = (await send(host, 'invite')).invitation
  await send(guest, 'join', token)
  const sale = { draftId: crypto.randomUUID(), revision: 2, items: [], total: 0, currency: 'UYU', paused: false }
  const received = new Promise((resolve) => guest.once('sale:update', (_, value) => resolve(value)))
  other.emit('sale:update', guestId, { ...sale, total: 100 })
  host.emit('sale:update', crypto.randomUUID(), { ...sale, total: 200 })
  host.emit('sale:update', guestId, { ...sale, payments: [] })
  host.emit('sale:update', guestId, sale)
  expect(await received).toEqual(sale)
}))
