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
  socket: Socket
  device: {
    id: string
    name: string
    type: 'desktop' | 'mobile'
    role: 'host' | 'guest'
    connected: boolean
  }
}

interface Room {
  id: string
  createdAt: number
  host: Member
  guest?: Member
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
  const members = room.guest ? [room.host, room.guest] : [room.host]
  const session = {
    id: room.id, hostId: room.host.device.id, createdAt: room.createdAt,
    devices: members.map(({ device }) => device)
  }
  for (const { socket, device } of members) socket.emit('link:state', { session, device })
}

export function link ({ server, acceptedOrigins, invitationTTL: ttlMs = 90_000 }: Props) {
  const origins = new Set([...envOrigins, ...acceptedOrigins].filter(Boolean))
  const io = new Server(server, {
    transports: ['websocket'],
    allowRequest: (req, callback) => callback(null, origins.has(req.headers.origin ?? ''))
  })

  // Una sesión por socket y un huésped por anfitrión en esta primera versión.
  const rooms = new Map<string, Room>()
  const invitations = new Map<string, Room>()
  const attempts = new Map<string, { count: number, until: number }>()

  function revoke (room: Room) {
    if (!room.invitation) return
    invitations.delete(room.invitation.code)
    invitations.delete(room.invitation.token)
    delete room.invitation
  }

  function leave (socket: Socket) {
    const room = rooms.get(socket.id)
    if (!room) return
    rooms.delete(socket.id)
    socket.emit('link:state', null)
    if (room.host.socket === socket) {
      revoke(room)
      if (room.guest) {
        rooms.delete(room.guest.socket.id)
        room.guest.socket.emit('link:state', null)
      }
    } else {
      delete room.guest
      sync(room)
    }
  }

  io.on('connection', (socket) => {
    socket.on('disconnect', () => leave(socket))

    socket.on('link:create', (_, reply: Reply) => {
      if (typeof reply !== 'function') return
      const current = rooms.get(socket.id)
      if (current && current.host.socket !== socket) return reply({ error: 'Ya estás en otra sesión.' })
      const room = current ?? { id: randomUUID(), createdAt: Date.now(), host: member(socket, 'host') }
      rooms.set(socket.id, room)
      sync(room)
      reply({})
    })

    socket.on('link:invite', (_, reply: Reply) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room || room.host.socket !== socket || room.guest) return reply({ error: 'No podés invitar ahora.' })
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
      if (!room?.invitation || room.guest) {
        limit.count++
        attempts.set(address, limit)
        return reply({ error: 'El código es incorrecto, ya se usó o venció.' })
      }

      // Consumir ambas credenciales antes de aceptar otro ingreso.
      revoke(room)
      room.guest = member(socket, 'guest')
      rooms.set(socket.id, room)
      sync(room)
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
      if (!room?.guest || room.host.socket !== socket || room.guest.device.id !== peerId) return
      const update = action.update.safeParse(data)
      if (update.success) room.guest.socket.emit('sale:update', room.host.device.id, update.data)
    })

    let pending = false
    socket.on('link:action', (hostId: unknown, payload: unknown, reply: (value: unknown) => void) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room || room.guest?.socket !== socket || room.host.device.id !== hostId) {
        return reply({ error: 'No hay un anfitrión vinculado.' })
      }
      const request = action.request.safeParse(payload)
      if (!request.success) return reply({ error: 'Acción inválida.' })
      if (pending) return reply({ error: 'Esperá a que termine la acción anterior.' })

      pending = true
      const guest = room.guest
      room.host.socket.timeout(4500).emit('link:action', guest.device.id, request.data, (err: Error | null, response: unknown) => {
        pending = false
        if (rooms.get(socket.id) !== room || room.guest !== guest) return reply({ error: 'La vinculación terminó.' })
        const parsed = action.result[request.data.event].safeParse(response)
        if (err || !parsed.success) return reply({ error: 'Sin confirmación. Revisá la venta antes de repetir la acción.' })
        reply(parsed.data)
      })
    })

    socket.on('link:ping', (sessionId: unknown, reply: Reply) => {
      if (typeof reply !== 'function') return
      const room = rooms.get(socket.id)
      if (!room?.guest || room.id !== sessionId) return reply({ error: 'No hay un dispositivo vinculado.' })
      const peer = room.host.socket === socket ? room.guest : room.host
      peer.socket.timeout(3000).emit('link:ping', room.id, (error: Error | null, received: boolean) => {
        reply(error || !received ? { error: 'El otro dispositivo no respondió.' } : {})
      })
    })
  })

  return io
}
