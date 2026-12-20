import { lensRouter, prepareLens } from './lens/router'
import express from 'express'
import { createServer as createHttpsServer } from 'node:https'
import { createServer as createHttpServer } from 'node:http'
import { connectToDB } from '@/config/db'
import { getErrorsDetails } from '@/errors'
import { PORT } from '@/lib/constants/envConstants'
import { ROUTES } from './lib/routes'
import { productsRouter } from './routers/productsRouter'
import { salesRouter } from './routers/salesRouter'
import { corsMiddleware } from './config/cors'
import { dashboardRouter } from './routers/dashboardRouter'
import { createServerOptions } from './config/https'
import { link } from './controllers/link/linkController'

async function main () {
  try {
    await connectToDB()
  } catch (err) {
    const error = getErrorsDetails(err)
    console.error(`${error.message} ${error.cause ? `(${error.cause})` : ''}`)
    return
  }

  const isDev = process.env.NODE_ENV === 'development'
  const app = express()

  const acceptedOrigins = ['https://zenith-delta-dusky.vercel.app']

  app.disable('x-powered-by')
  app.use(corsMiddleware({ acceptedOrigins }))

  if (process.env.LENS_ENABLED === '1') app.use('/lens', lensRouter)
  app.use(ROUTES.PRODUCTS, productsRouter)
  app.use(ROUTES.SALES, salesRouter)
  app.use(ROUTES.DASHBOARD, dashboardRouter)

  app.use((_, res) => res.status(404).end())

  const server = isDev
    ? createHttpsServer(createServerOptions(), app)
    : createHttpServer(app)

  server.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`Servidor ${isDev ? 'HTTPS' : 'HTTP'} levantado en el puerto :${PORT}`)
  })

  link({ server, acceptedOrigins })
  if (process.env.LENS_ENABLED === '1' && process.env.LENS_PRELOAD !== '0') prepareLens()
}

await main()
