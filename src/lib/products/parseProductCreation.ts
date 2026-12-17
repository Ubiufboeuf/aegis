import multer from 'multer'
import type { Request, Response } from 'express'
import type { ProductImageInput } from '@/types/productsTypes'
import { MAX_PRODUCT_IMAGES, MAX_IMAGE_BYTES } from '@/lib/constants/imageConstants'
import { HttpError } from '@/errors/HttpError'
import { getBody } from '@/utils/request'

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: MAX_PRODUCT_IMAGES,
    fileSize: MAX_IMAGE_BYTES,
    fields: 1,
    fieldSize: 128 * 1024
  }
}).array('images', MAX_PRODUCT_IMAGES)

interface ProductCreationRequest {
  data: unknown
  images: ProductImageInput[]
}

function parseMultipart (req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => {
      if (err) {
        reject(new HttpError('Archivos o formulario inválidos', null, 400))
        return
      }

      resolve()
    })
  })
}

function parseJSON (body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    throw new HttpError('JSON inválido', null, 400)
  }
}

export async function parseProductCreation (req: Request, res: Response): Promise<ProductCreationRequest> {
  if (!req.is('multipart/form-data')) {
    const body = await getBody(req)

    return {
      data: parseJSON(String(body)),
      images: []
    }
  }

  await parseMultipart(req, res)

  if (
    !req.body ||
    Object.keys(req.body).length !== 1 ||
    typeof req.body.product !== 'string'
  ) {
    throw new HttpError('Datos del producto inválidos', null, 400)
  }

  const files = Array.isArray(req.files) ? req.files : []

  return {
    data: parseJSON(req.body.product),
    images: files.map((file) => ({
      id: file.originalname,
      data: file.buffer
    }))
  }
}
