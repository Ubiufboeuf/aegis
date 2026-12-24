import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import type { Server as HttpServer } from 'node:http'
import type { Server as HttpsServer } from 'node:https'
import { Server, type Socket } from 'socket.io'
import { envOrigins } from '@/lib/constants/envConstants'
import { action } from './actions'

interface Props {
  server: HttpServer | HttpsServer
  acceptedOrigins: string[]
  invitationTTL?: number
}

interface Member {
  key?: string
  timer?: ReturnType<typeof setTimeout>
  socket: Socket
  device: {
    id: string
    name: string
    type: 'desktop' | 'mobile'
    role: 'host' | 'guest'
    connected: boolean
    context?: string
    editor?: string
  }
}

interface Room {
  id: string
  createdAt: number
  host: Member
  guests: Map<string, Member>
  sequence: number
  invitation?: { code: string, token: string, expiresAt: number }
}

type Reply = (result: { error?: string, invitation?: { code: string, token: string, ttlMs: number } }) => void

function member (socket: Socket, role: 'host' | 'guest'): Member {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(socket.handshake.headers['user-agent'] ?? '')
  return {
    socket,
    device: {
      id: randomUUID(), role, connected: true,
      name: mobile ? 'Celular' : 'Computadora',
      type: mobile ? 'mobile' : 'desktop'
    }
  }
}

function sync (room: Room) {
  const members = [room.host, ...room.guests.values()]
  const session = {
    id: room.id, hostId: room.host.device.id, createdAt: room.createdAt,
    devices: members.map(({ device }) => device)
  }
  for (const { socket, device, key } of members) {
    if (!socket.connected) continue
    const view = device.role === 'host' ? session : { ...session, devices: [room.host.device, device] }
    socket.emit('link:state', { session: view, device, key })
  }
}

export function link ({ server, acceptedOrigins, invitationTTL: ttlMs = 90_000 }: Props) {
  const origins = new Set([...envOrigins, ...acceptedOrigins].filter(Boolean))
  const io = new Server(server, {
    // Keep Link's client on WebSocket; Sync can also receive push events
    // through Engine.IO long polling when a proxy blocks WebSocket upgrades.
    transports: ['websocket', 'polling'],
    cors: { origin: [...origins], methods: ['GET', 'POST'] },
    allowRequest: (req, callback) => callback(null, origins.has(req.headers.origin ?? ''))
  })

  // Una sesión por socket.
  const rooms = new Map<string, Room>()
  const invitations = new Map<string, Room>()
  const attempts = new Map<string, { count: number, until: number }>()

  const tickets = new Map<string, { room: Room, user: Member }>()

  function forget (user: Member) {
    clearTimeout(user.timer)
    if (user.key) tickets.delete(user.key)
    delete user.key
  }

  function issue (room: Room, user: Member) {
    forget(user)
    if (user.socket.handshake.auth?.persist !== true) return
    user.key = randomBytes(32).toString('hex')
    tickets.set(user.key, { room, user })
  }

  function revoke (room: Room) {
    if (!room.invitation) return
    invitations.delete(room.invitation.code)
    invitations.delete(room.invitation.token)
    delete room.invitation
  }

  function leave (socket: Socket) {
    const room = rooms.get(socket.id)
    if (!room) return
    const closing = room.host.socket === socket
    const departing = closing ? [room.host, ...room.guests.values()] : [room.guests.get(socket.id)]
    for (const user of departing) {
      if (!user) continue
      forget(user)
      rooms.delete(user.socket.id)
      room.guests.delete(user.socket.id)
      user.socket.emit('link:state', null)
    }
    if (closing) revoke(room)
    else sync(room)
  }

  io.on('connection', (socket) => {
    socket.on('disconnect', () => {
      const room = rooms.get(socket.id)
      if (!room) return
      const user = room.host.socket === socket ? room.host : room.guests.get(socket.id)
      if (!user?.key) return leave(socket)
      if (user === room.host) revoke(room)
      delete user.device.context
      delete user.device.editor
      user.device.connected = false
      user.timer = setTimeout(() => leave(socket), 30000)
      sync(room)
    })

    socket.on('link:resume', (key: unknown, reply: (ok: boolean) => void) => {
      if (typeof reply !== 'function') return
      const ticket = typeof key === 'string' && tickets.get(key)
      if (!ticket || rooms.has(socket.id) || ticket.user.device.connected) return reply(false)
      const { user, room } = ticket
      rooms.delete(user.socket.id)
      if (user !== room.host) {
        room.guests.delete(user.socket.id)
        room.guests.set(socket.id, user)
      }
      user.socket = socket
      user.device.connected = true
      rooms.set(socket.id, room)
      issue(room, user)
      sync(room)
      reply(true)
    })

    socket.on('link:context', (context: string, editor?: string) => {
      const room = rooms.get(socket.id)
      if (!room || room.host.socket !== socket || !['hub', 'sale', 'camera', 'other', 'products', 'sales', 'product'].includes(context)) return
      if (context === 'product' && (typeof editor !== 'string' || !/^[a-f0-9-]{36}$/.test(editor))) return
      if (context !== 'product') editor = undefined
      if (room.host.device.context === context && room.host.device.editor === editor) return
      room.host.device.editor = editor
      room.host.device.context = context
      sync(room)
    })

    let sending = false
    socket.on('link:photo', (target: string, bytes: unknown, reply: (ok: boolean) => void) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room || room.guests.get(socket.id)?.socket !== socket || room.host.device.id !== target ||
          (room.host.device.context !== 'camera' && room.host.device.context !== 'product') || !room.host.socket.connected || sending ||
          !Buffer.isBuffer(bytes) || bytes.length > 650000 || bytes[0] !== 255 || bytes[1] !== 216) return reply(false)
      sending = true
      room.host.socket.timeout(30000).emit('link:photo', room.guests.get(socket.id)!.device.id, bytes, (err: Error | null, ok: boolean) => {
        sending = false
        reply(!err && ok === true && room.guests.get(socket.id)?.socket === socket)
      })
    })

    let asking = false
    socket.on('link:navigate', (target: string | { hostId: string, destination: string }, reply: (ok: boolean) => void) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      const hostId = typeof target === 'string' ? target : target?.hostId
      const destination = typeof target === 'string' ? 'sale' : target?.destination
      if (!['sale', 'product', 'sales', 'products'].includes(destination)) return reply(false)
      if (asking || room?.guests.get(socket.id)?.socket !== socket || room.host.device.id !== hostId || !room.host.socket.connected) return reply(false)
      asking = true
      room.host.socket.timeout(30000).emit('link:navigate', room.guests.get(socket.id)!.device.id, destination, (err: Error | null, ok: boolean) => {
        asking = false
        reply(!err && ok === true && room.guests.get(socket.id)?.socket === socket)
      })
    })

    socket.on('link:create', (_, reply: Reply) => {
      if (typeof reply !== 'function') return
      const current = rooms.get(socket.id)
      if (current && current.host.socket !== socket) return reply({ error: 'Ya estás en otra sesión.' })
      const room = current ?? { id: randomUUID(), createdAt: Date.now(), host: member(socket, 'host'), guests: new Map<string, Member>(), sequence: 0 }
      rooms.set(socket.id, room)
      sync(room)
      reply({})
    })

    socket.on('link:invite', (_, reply: Reply) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room || room.host.socket !== socket) return reply({ error: 'No podés invitar ahora.' })
      let code: string
      do {
        code = String(randomInt(100000, 1000000))
      } while (invitations.has(code))
      revoke(room)
      const token = randomBytes(24).toString('hex')
      room.invitation = { code, token, expiresAt: Date.now() + ttlMs }
      invitations.set(code, room)
      invitations.set(token, room)
      reply({ invitation: { code, token, ttlMs } })
    })

    socket.on('link:cancel', () => {
      const room = rooms.get(socket.id)
      if (room?.host.socket === socket) revoke(room)
    })

    socket.on('link:join', (code: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return
      if (rooms.has(socket.id)) return reply({ error: 'Salí de la sesión actual antes de unirte.' })
      const now = Date.now()
      const address = socket.handshake.address
      for (const [ip, entry] of attempts) {
        if (entry.until <= now) attempts.delete(ip)
      }
      const limit = attempts.get(address) ?? { count: 0, until: now + 60_000 }
      if (limit.count >= 8) return reply({ error: 'Demasiados intentos. Esperá un minuto.' })
      const room = typeof code === 'string' ? invitations.get(code) : undefined
      if (room?.invitation && room.invitation.expiresAt <= now) revoke(room)
      if (!room?.invitation || !room.host.socket.connected) {
        limit.count++
        attempts.set(address, limit)
        return reply({ error: 'El código es incorrecto, ya se usó o venció.' })
      }

      // Consumir ambas credenciales antes de aceptar otro ingreso.
      revoke(room)
      const guest = member(socket, 'guest')
      guest.device.name += ' ' + ++room.sequence
      room.guests.set(socket.id, guest)
      if (!room.host.key) issue(room, room.host)
      issue(room, guest)
      rooms.set(socket.id, room)
      sync(room)
      reply({})
    })

    socket.on('link:remove', (id: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      const guest = room?.host.socket === socket && [...room.guests.values()].find(user => user.device.id === id)
      if (!guest) return reply({ error: 'Dispositivo no disponible.' })
      leave(guest.socket)
      reply({})
    })

    socket.on('link:leave', (_, reply: Reply) => {
      if (typeof reply !== 'function') return
      leave(socket)
      reply({})
    })

    // El destino siempre se resuelve desde la sesión del remitente.
    socket.on('sale:update', (peerId: unknown, data: unknown) => {
      const room = rooms.get(socket.id)
      if (!room || room.host.socket !== socket) return
      const guest = [...room.guests.values()].find(user => user.device.id === peerId)
      if (!guest?.device.connected) return
      const update = action.update.safeParse(data)
      if (update.success) guest.socket.emit('sale:update', room.host.device.id, update.data)
    })

    let pending = false
    socket.on('link:action', (hostId: unknown, payload: unknown, reply: (value: unknown) => void) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room || !room.host.socket.connected || room.guests.get(socket.id)?.socket !== socket || room.host.device.id !== hostId) {
        return reply({ error: 'No hay un anfitrión vinculado.' })
      }
      const request = action.request.safeParse(payload)
      if (!request.success) return reply({ error: 'Acción inválida.' })
      if (request.data.event === 'catalog:scan' && room.host.device.context !== 'products') {
        return reply({ error: 'El anfitrión ya no está en Productos.' })
      }
      if (request.data.event === 'product:code' && room.host.device.editor !== request.data.data.editor) {
        return reply({ error: 'El formulario cambió.' })
      }
      if (pending) return reply({ error: 'Esperá a que termine la acción anterior.' })

      pending = true
      const guest = room.guests.get(socket.id)!
      room.host.socket.timeout(30000).emit('link:action', guest.device.id, request.data, (err: Error | null, response: unknown) => {
        pending = false
        if (rooms.get(socket.id) !== room || room.guests.get(socket.id) !== guest) return reply({ error: 'La vinculación terminó.' })
        const parsed = action.result[request.data.event].safeParse(response)
        if (err || !parsed.success) return reply({ error: 'Sin confirmación. Revisá el resultado antes de repetir la acción.' })
        reply(parsed.data)
      })
    })

    socket.on('link:ping', (sessionId: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room?.guests.size || room.id !== sessionId) return reply({ error: 'No hay un dispositivo vinculado.' })
      const peer = room.host.socket === socket ? [...room.guests.values()].find(user => user.device.connected) : room.host
      if (!peer?.device.connected) return reply({ error: 'Sin conexión.' })
      peer.socket.timeout(3000).emit('link:ping', room.id, (error: Error | null, received: boolean) => {
        reply(error || !received ? { error: 'El otro dispositivo no respondió.' } : {})
      })
    })
  })

  return io
}
