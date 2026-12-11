import { readFileSync } from 'node:fs'
import type { ServerOptions } from 'node:https'

export function createServerOptions (): ServerOptions {
  return {
    key: readFileSync('.cert/key.pem'),
    cert: readFileSync('.cert/cert.pem')
  }
}
