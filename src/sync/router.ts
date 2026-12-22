import { Router } from 'express'
import { db } from '@/config/db'
import { pullSync } from './service'

export const syncRouter = Router()

syncRouter.get('/:resource', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  const { resource } = req.params
  const { epoch, cursor = '0', limit = '100' } = req.query
  if ((resource !== 'products' && resource !== 'sales') ||
      (epoch !== undefined && (typeof epoch !== 'string' || !/^[\w-]{1,100}$/.test(epoch))) ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)) ||
      (!epoch && Number(cursor) !== 0) ||
      typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
    res.status(400).json({ message: 'Parámetros de sincronización inválidos' })
    return
  }

  try {
    res.json(await pullSync(db, resource, epoch, Number(cursor), Number(limit)))
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/no such table: sync(?:Meta|Changes)|Sync requiere la migración/i.test(message)) {
      res.status(503).json({ message: 'Zenith Sync requiere bun run sync:migrate' })
      return
    }
    console.error('[Sync]', error)
    res.status(503).json({ message: 'Sincronización no disponible' })
  }
})
