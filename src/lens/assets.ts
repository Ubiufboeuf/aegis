import { createHash } from 'node:crypto'
export const assets = {
  'dinov2-small.onnx': '3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917',
  'eng.traineddata.gz': '18c1ac52b75e35d44735fb6c2a60acfaf23033524653200738e98f0243edb75b'
}
export type Asset = keyof typeof assets
export const keyFor = (name: Asset) => 'lens/models/' + assets[name] + '/' + name
export function verify (name: Asset, data: Uint8Array) {
  if (createHash('sha256').update(data).digest('hex') !== assets[name]) throw new Error('Archivo de Lens incorrecto: ' + name)
  return data
}
