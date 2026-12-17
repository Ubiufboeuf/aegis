import sharp from 'sharp'
import { createHash } from 'node:crypto'
import { HttpError } from '@/errors/HttpError'
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_DIMENSION, IMAGE_QUALITY } from '@/lib/constants/imageConstants'

export async function prepareProductImage (input: Buffer) {
  if (input.length === 0 || input.length > MAX_IMAGE_BYTES) {
    throw new HttpError('Tamaño de imagen inválido', null, 400)
  }

  let data: Buffer

  try {
    const image = sharp(input, {
      limitInputPixels: MAX_IMAGE_PIXELS
    })

    const metadata = await image.metadata()

    if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? '')) {
      throw new Error('Formato no admitido')
    }

    if ((metadata.pages ?? 1) > 1) {
      throw new Error('Imagen animada')
    }

    data = await image
      .rotate()
      .resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: IMAGE_QUALITY })
      .toBuffer()
  } catch {
    throw new HttpError('Imagen inválida o formato no admitido', null, 400)
  }

  return {
    data,
    contentType: 'image/webp' as const,
    byteSize: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
    sourceSha256: createHash('sha256').update(input).digest('hex')
  }
}
