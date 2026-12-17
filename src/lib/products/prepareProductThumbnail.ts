import sharp from 'sharp'
import { THUMBNAIL_DIMENSION, THUMBNAIL_QUALITY } from '@/lib/constants/imageConstants'

export async function prepareProductThumbnail (input: Buffer) {
  const data = await sharp(input)
    .resize({
      width: THUMBNAIL_DIMENSION,
      height: THUMBNAIL_DIMENSION,
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    })
    .webp({ quality: THUMBNAIL_QUALITY })
    .toBuffer()

  return {
    data,
    contentType: 'image/webp' as const,
    byteSize: data.length
  }
}
