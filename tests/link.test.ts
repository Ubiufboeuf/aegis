import { expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { io as client, type Socket } from 'socket.io-client'
import { link } from '../src/controllers/link/linkController'

const origin = 'https://localhost:4321'

async function withServer (run: (host: Socket, guest: Socket, other: Socket, connect: () => Socket) => Promise<void>, invitationTTL?: number, persist = false) {
  const server = createServer()
  const io = link({ server, acceptedOrigins: [origin], invitationTTL })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Puerto no disponible')

  const connect = () => client(`http://127.0.0.1:${address.port}`, {
    extraHeaders: { Origin: origin },
    auth: { persist },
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
    await run(...sockets, connect)
  } finally {
    for (const socket of sockets) socket.disconnect()
    await io.close()
  }
}

function send (socket: Socket, event: string, value?: string) {
  return socket.timeout(1500).emitWithAck('link:' + event, value)
}

test('Renovar invalida el PIN y el QR. Un ingreso por invitación.', () => withServer(async (host, guest, other) => {
  await send(host, 'create')
  const old = (await send(host, 'invite')).invitation
  const { code, token } = (await send(host, 'invite')).invitation
  expect(code).toMatch(/^\d{6}$/)
  expect((await send(guest, 'join', old.code)).error).toBeTruthy()
  expect((await send(guest, 'join', old.token)).error).toBeTruthy()

  const results = await Promise.all([send(guest, 'join', code), send(other, 'join', token)])
  expect(results.filter((result) => !result.error)).toHaveLength(1)
  expect((await send(host, 'invite')).invitation).toBeTruthy()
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

test('Al navegar se recupera la identidad y se rota la credencial privada', () => withServer(async (host, guest, other) => {
  await send(host, 'create')
  const { code } = (await send(host, 'invite')).invitation
  const first = new Promise<{ key: string, device: { id: string } }>((resolve) => host.once('link:state', resolve))
  await send(guest, 'join', code)
  const state = await first
  expect(state.key).toHaveLength(64)
  expect(await send(other, 'resume', state.key)).toBe(false)
  const waiting = new Promise<void>((resolve) => guest.once('link:state', () => resolve()))
  host.disconnect()
  await waiting
  const next = new Promise<typeof state>((resolve) => other.once('link:state', resolve))
  expect(await send(other, 'resume', state.key)).toBe(true)
  const resumed = await next
  expect(resumed.device.id).toBe(state.device.id)
  expect(resumed.key).not.toBe(state.key)
  await send(other, 'leave')
  expect(await send(other, 'resume', resumed.key)).toBe(false)
}, undefined, true))

test('Solo el huésped vinculado puede solicitar la navegación al anfitrión', () => withServer(async (host, guest, other) => {
  await send(host, 'create')
  const { code } = (await send(host, 'invite')).invitation
  let hostId = ''
  guest.once('link:state', (state) => { hostId = state.session.hostId })
  await send(guest, 'join', code)
  expect(await send(other, 'navigate', hostId)).toBe(false)
  host.once('link:navigate', (_, _destination, reply) => reply(false))
  expect(await send(guest, 'navigate', hostId)).toBe(false)
  host.once('link:navigate', (_, _destination, reply) => reply(true))
  expect(await send(guest, 'navigate', hostId)).toBe(true)
}))

test('Destino permitido y lectura asociada al editor activo', () => withServer(async (host, guest) => {
  await send(host, 'create')
  const { code } = (await send(host, 'invite')).invitation
  let hostId = ''
  guest.on('link:state', (state) => { hostId = state.session.hostId })
  await send(guest, 'join', code)
  const navigate = (destination: string) => guest.timeout(1500).emitWithAck('link:navigate', { destination, hostId })
  expect(await navigate('https://example.org')).toBe(false)
  for (const route of ['sale', 'product', 'sales', 'products']) {
    host.once('link:navigate', (_, destination, reply) => reply(route === destination))
    expect(await navigate(route)).toBe(true)
  }
  const editor = crypto.randomUUID()
  const scan = (id: string) => guest.timeout(1500).emitWithAck('link:action', hostId, {
    event: 'product:code', data: { editor: id, code: '00123', target: 'BARCODE_PROVIDER' }
  })
  expect((await scan(editor)).error).toBeTruthy()
  const changed = new Promise((resolve) => guest.once('link:state', resolve))
  host.emit('link:context', 'product', editor)
  await changed
  expect((await scan(crypto.randomUUID())).error).toBeTruthy()
  host.once('link:action', (_, request, reply) => reply({ value: request.data.code }))
  expect(await scan(editor)).toEqual({ value: '00123' })
}))

test('El escaneo de catálogo solo se entrega en Productos y conserva ceros iniciales', () => withServer(async (host, guest, other) => {
  await send(host, 'create')
  const { code } = (await send(host, 'invite')).invitation
  let hostId = ''
  guest.on('link:state', (state) => { hostId = state.session.hostId })
  await send(guest, 'join', code)
  const scan = (client: typeof guest, data: unknown) => client.timeout(1500).emitWithAck('link:action', hostId, {
    event: 'catalog:scan', data
  })
  const visit = async (page: string) => {
    const changed = new Promise((resolve) => guest.once('link:state', resolve))
    host.emit('link:context', page)
    await changed
  }
  const input = { code: ' 00123 ' }
  expect((await scan(guest, input)).error).toBeTruthy()
  await visit('products')
  expect((await scan(other, input)).error).toBeTruthy()
  for (const data of [{ code: ' ' }, { code: '1'.repeat(129) }, { ...input, draftId: crypto.randomUUID() }]) {
    expect((await scan(guest, data)).error).toBeTruthy()
  }
  host.once('link:action', (_, request, reply) => reply({ value: request.data.code }))
  expect(await scan(guest, input)).toEqual({ value: '00123' })
  await visit('sale')
  expect((await scan(guest, input)).error).toBeTruthy()
}))

test('Link transmite las opciones de un código y valida el ID elegido', () => withServer(async (host, guest) => {
  await send(host, 'create')
  const invite = (await send(host, 'invite')).invitation
  let hostId = ''
  guest.on('link:state', state => { if (state) hostId = state.session.hostId })
  await send(guest, 'join', invite.code)
  const data = { draftId: crypto.randomUUID(), revision: 0, code: '00123' }
  const matches = ['Azul', 'Verde'].map(subtitle => ({
    id: crypto.randomUUID(), title: 'Mando', brand: '8BitDo', subtitle, mainCode: '00123',
    salePrice: 15000, saleCurrency: 'UYU', stock: 4
  }))
  host.on('link:action', (_, action, reply) => {
    reply({ value: action.data.productId === matches[1]!.id ? 'Verde' : { matches } })
  })
  const scan = (productId?: string) => guest.timeout(1500).emitWithAck('link:action', hostId, {
    event: 'product:scan', data: { ...data, productId }
  })
  expect(await scan()).toEqual({ value: { matches } })
  expect((await scan('inválido')).error).toBeTruthy()
  expect(await scan(matches[1]!.id)).toEqual({ value: 'Verde' })
}))

test('Dos huéspedes independientes, expulsión selectiva y cierre global', () => withServer(async (host, first, second) => {
  let id = ''
  let hostId = ''
  first.on('link:state', state => { if (state) id = state.device.id })
  second.on('link:state', state => { if (state) hostId = state.session.hostId })
  await send(host, 'create')
  for (const guest of [first, second]) {
    expect(await send(guest, 'join', (await send(host, 'invite')).invitation.code)).toEqual({})
  }
  expect((await send(second, 'remove', id)).error).toBeTruthy()
  host.on('link:navigate', (_, __, reply) => reply(true))
  expect(await Promise.all([first, second].map(g => send(g, 'navigate', hostId)))).toEqual([true, true])
  expect(await send(host, 'remove', id)).toEqual({})
  expect(await send(first, 'navigate', hostId)).toBe(false)
  expect(await send(second, 'navigate', hostId)).toBe(true)
  await send(host, 'leave')
  expect(await send(second, 'create')).toEqual({})
}, undefined, true))

test('Doce huéspedes, reanudación individual y distribución selectiva', () => withServer(async (host, first, second, connect) => {
  const guests = [first, second, ...Array.from({ length: 10 }, connect)]
  const resumed = connect()
  try {
    await send(host, 'create')
    const ids: string[] = []
    let ticket = ''
    let size = 0
    host.on('link:state', state => { size = state?.session.devices.length ?? 0 })
    for (const guest of guests) {
      guest.on('link:state', state => {
        if (!state) return
        if (!ids.includes(state.device.id)) ids.push(state.device.id)
        if (guest === first) ticket = state.key
      })
      const { code } = (await send(host, 'invite')).invitation
      expect(await send(guest, 'join', code)).toEqual({})
    }
    await send(host, 'create')
    expect(size).toBe(13)
    expect(new Set(ids).size).toBe(12)
    const offline = new Promise<void>(resolve => host.once('link:state', () => resolve()))
    first.disconnect()
    await offline
    const restored = new Promise<string>(resolve => resumed.once('link:state', state => resolve(state.device.id)))
    expect(await send(resumed, 'resume', ticket)).toBe(true)
    expect(await restored).toBe(ids[0]!)
    const sale = { draftId: crypto.randomUUID(), revision: 1, items: [], total: 0, currency: 'UYU', paused: false }
    const received = [resumed, ...guests.slice(1)].map(socket => new Promise<number>(resolve => socket.once('sale:update', (_, data) => resolve(data.revision))))
    ids.forEach((id, i) => host.emit('sale:update', id, { ...sale, revision: i + 1 }))
    expect(await Promise.all(received)).toEqual(ids.map((_, i) => i + 1))
    await send(second, 'leave')
    await send(host, 'create')
    expect(size).toBe(12)
    const { token } = (await send(host, 'invite')).invitation
    host.emit('link:cancel')
    await send(host, 'create')
    expect((await send(second, 'join', token)).error).toBeTruthy()
  } finally {
    for (const socket of [...guests, resumed]) socket.disconnect()
  }
}, undefined, true))
