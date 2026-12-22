import type { Server } from 'socket.io'
import { subscribeSyncCommits } from './commits'
import { sameHead, type SyncHead } from './head'

interface Options {
  readHead: () => Promise<SyncHead>
  debounceMs?: number
  pollMs?: number
}

/**
 * One publisher per Aegis instance. Local writes wake it immediately.
 * The periodic head check covers other replicas, imports and lost signals.
 * No per-client DB reads, no data payloads, no dependency on Link sessions.
 */
export function attachSyncRealtime (io: Server, { readHead, debounceMs = 150, pollMs = 30000 }: Options) {
  const namespace = io.of('/sync-v1')
  const awaiting = new Set<string>()
  let head: SyncHead | undefined
  let unavailable = false
  let running = false
  let dirty = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let interval: ReturnType<typeof setInterval> | undefined

  function schedule () {
    if (disposed || !namespace.sockets.size) return
    dirty = true
    if (running || timer) return
    timer = setTimeout(() => {
      timer = undefined
      void check()
    }, debounceMs)
    timer.unref?.()
  }

  async function check () {
    if (disposed || !namespace.sockets.size || running) return
    running = true
    dirty = false
    const waiting = [...awaiting]
    awaiting.clear()
    try {
      const next = await readHead()
      if (disposed || !namespace.sockets.size) return
      if (unavailable || !sameHead(head, next)) namespace.emit('sync:head', next)
      else for (const id of waiting) namespace.sockets.get(id)?.emit('sync:head', next)
      head = next
      unavailable = false
    } catch (error) {
      if (disposed) return
      // Avoid a log storm when the additive migration is not installed yet.
      if (!unavailable) console.warn('[Sync] No se pudo consultar la revisión:', error instanceof Error ? error.message : error)
      if (!unavailable) namespace.emit('sync:unavailable')
      else for (const id of waiting) namespace.sockets.get(id)?.emit('sync:unavailable')
      unavailable = true
      head = undefined
    } finally {
      running = false
      if (dirty) schedule()
    }
  }

  namespace.on('connection', socket => {
    // Share the next fresh read with every connecting client, even when
    // the head did not change. A reconnect never relies on a cached broadcast.
    awaiting.add(socket.id)
    if (!interval) {
      interval = setInterval(schedule, pollMs)
      interval.unref?.()
    }
    schedule()
    socket.on('disconnect', () => {
      awaiting.delete(socket.id)
      if (namespace.sockets.size) return
      clearInterval(interval)
      clearTimeout(timer)
      interval = undefined
      timer = undefined
      head = undefined
    })
  })

  const unsubscribe = subscribeSyncCommits(schedule)
  function close () {
    disposed = true
    awaiting.clear()
    unsubscribe()
    clearTimeout(timer)
    clearInterval(interval)
  }
  return { close }
}
