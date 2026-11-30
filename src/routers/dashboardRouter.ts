import { getKPIs } from '@/controllers/dashboard/kpisController'
import { Router } from 'express'

export const dashboardRouter = Router()

dashboardRouter.get('/kpis', getKPIs)
