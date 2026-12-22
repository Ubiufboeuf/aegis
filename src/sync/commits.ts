// The SQL journal remains authoritative. This signal only wakes the publisher
// after a successful commit, so a notification failure cannot break a write.
const listeners = new Set<() => void>()

export function notifySyncCommit () {
  for (const listener of listeners) {
    try { listener() } catch (error) { console.error('[Sync] Notificación:', error) }
  }
}

export function subscribeSyncCommits (listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
