import { describe, expect, test } from 'bun:test'
import sharp from 'sharp'
import { prepareProductImage } from '@/lib/products/prepareProductImage'
import { MAX_IMAGE_BYTES } from '@/lib/constants/imageConstants'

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
