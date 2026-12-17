import { describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import { prepareProductImage } from '@/lib/products/prepareProductImage'
import { MAX_IMAGE_BYTES, THUMBNAIL_DIMENSION } from '@/lib/constants/imageConstants'
import { prepareProductThumbnail } from '@/lib/products/prepareProductThumbnail'

describe('Preparación de imágenes de productos', () => {
  test('Convierte y reduce una imagen a WebP', async () => {
    const original = await sharp({
      create: {
        width: 2400,
        height: 1200,
        channels: 3,
        background: '#ff0000'
      }
    }).png().toBuffer()

    const result = await prepareProductImage(original)
    const metadata = await sharp(result.data).metadata()

    expect(metadata.format).toBe('webp')
    expect(metadata.width).toBe(1600)
    expect(metadata.height).toBe(800)
    expect(result.byteSize).toBe(result.data.length)
    expect(result.sha256).toHaveLength(64)
  })

  test('Produce resultados idénticos para la misma imagen', async () => {
    const original = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: '#0000ff'
      }
    }).png().toBuffer()

    const first = await prepareProductImage(original)
    const second = await prepareProductImage(original)

    expect(first.sha256).toBe(second.sha256)
    expect(first.sourceSha256).toBe(second.sourceSha256)
  })

  test('Rechaza archivos que no son imágenes', async () => {
    expect(
      prepareProductImage(Buffer.from('Archivo inválido'))
    ).rejects.toThrow()
  })

  test('Rechaza archivos vacíos', async () => {
    expect(
      prepareProductImage(Buffer.alloc(0))
    ).rejects.toThrow()
  })

  test('Rechaza archivos demasiado grandes', async () => {
    expect(
      prepareProductImage(Buffer.alloc(MAX_IMAGE_BYTES + 1))
    ).rejects.toThrow()
  })
})

describe('Preparación de miniaturas de productos', () => {
  test('Genera una miniatura WebP de 96 × 96', async () => {
    const input = await sharp({
      create: {
        width: 1600,
        height: 900,
        channels: 3,
        background: '#ff0000'
      }
    }).png().toBuffer()

    const thumbnail = await prepareProductThumbnail(input)
    const metadata = await sharp(thumbnail.data).metadata()

    expect(metadata.format).toBe('webp')
    expect(metadata.width).toBe(THUMBNAIL_DIMENSION)
    expect(metadata.height).toBe(THUMBNAIL_DIMENSION)
    expect(thumbnail.contentType).toBe('image/webp')
    expect(thumbnail.byteSize).toBe(thumbnail.data.length)
    expect(thumbnail.byteSize).toBeGreaterThan(0)
  })

  test('Conserva la proporción y añade fondo transparente', async () => {
    const input = await sharp({
      create: {
        width: 400,
        height: 800,
        channels: 3,
        background: '#0000ff'
      }
    }).png().toBuffer()

    const thumbnail = await prepareProductThumbnail(input)

    const { data, info } = await sharp(thumbnail.data)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    const alphaAt = (x: number, y: number) =>
      data[(y * info.width + x) * info.channels + 3]

    expect(alphaAt(0, 48)).toBe(0)
    expect(alphaAt(48, 48)).toBe(255)
    expect(alphaAt(95, 48)).toBe(0)
    expect(alphaAt(48, 0)).toBe(255)
  })

  test('Genera miniaturas deterministas', async () => {
    const input = await sharp({
      create: {
        width: 600,
        height: 600,
        channels: 3,
        background: '#00ff00'
      }
    }).png().toBuffer()

    const first = await prepareProductThumbnail(input)
    const second = await prepareProductThumbnail(input)

    expect(first.data.equals(second.data)).toBe(true)
  })

  test('Rechaza datos que no representan una imagen', async () => {
    await expect(
      prepareProductThumbnail(Buffer.from('invalid'))
    ).rejects.toThrow()
  })
})
