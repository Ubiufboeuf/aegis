import sharp from 'sharp'
import * as ort from 'onnxruntime-node'
import { gunzipSync } from 'node:zlib'
import { verify, type Asset } from './assets'

type Reader = {
  FS: { writeFile: (name: string, data: Uint8Array) => void, unlink: (name: string) => void }
  TessBaseAPI: new () => {
    Init: (path: null, lang: string, mode: number, config: string) => number
    SetVariable: (key: string, value: string) => void
    SetImageFile: (orientation: number, rotation: number) => number
    GetUTF8Text: () => string
    Clear: () => void
  }
}

export async function createModel (read: (name: Asset) => Promise<Uint8Array>) {
  const [weights, dictionary] = await Promise.all([read('dinov2-small.onnx'), read('eng.traineddata.gz')])
  const session = await ort.InferenceSession.create(verify('dinov2-small.onnx', weights), { intraOpNumThreads: 2, interOpNumThreads: 1 })
  const core: Reader = await require('tesseract.js-core/tesseract-core-simd-lstm.wasm.js')()
  core.FS.writeFile('/eng.traineddata', gunzipSync(verify('eng.traineddata.gz', dictionary)))
  core.FS.writeFile('/lens.cfg', Buffer.from('tessedit_pageseg_mode 11\n'))
  const reader = new core.TessBaseAPI()
  if (reader.Init(null, 'eng', 1, '/lens.cfg') !== 0) throw new Error('OCR no disponible')
  reader.SetVariable('tessedit_pageseg_mode', '11')

  async function embed (image: Buffer) {
    const n = 224 * 224
    const data = await sharp(image, { limitInputPixels: 32e6 }).rotate().flatten({ background: 'white' })
      .resize(224, 224, { fit: 'contain', background: 'white' }).toColourspace('srgb').removeAlpha().raw().toBuffer()
    const tensor = new Float32Array(n * 3)
    const mean = [.485, .456, .406]
    const std = [.229, .224, .225]
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) tensor[c*n+i] = (data[i*3+c]! / 255 - mean[c]!) / std[c]!
    }
    const out = await session.run({ pixel_values: new ort.Tensor('float32', tensor, [1, 3, 224, 224]) })
    const vector = (out.last_hidden_state!.data as Float32Array).slice(0, 384)
    const norm = Math.hypot(...vector)
    if (!norm || vector.length !== 384) throw new Error('Vector inválido')
    return vector.map(v => v / norm)
  }

  async function text (image: Buffer) {
    const pixels = await sharp(image, { limitInputPixels: 3e6 }).rotate().resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true }).greyscale().png({ compressionLevel: 1 }).toBuffer()
    core.FS.writeFile('/input', pixels)
    try {
      if (reader.SetImageFile(1, 0) === 1) return ''
      return reader.GetUTF8Text().trim().slice(0, 600)
    } finally {
      reader.Clear()
      core.FS.unlink('/input')
    }
  }
  return { embed, text }
}
