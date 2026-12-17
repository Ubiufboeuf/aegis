import { describe, expect, test } from 'bun:test'
import { validateProductCreation } from '@/validations/productsValidations'

function createPayload () {
  return {
    id: crypto.randomUUID(),
    title: 'Producto de prueba',
    costPrice: 1000,
    costCurrency: 'USD',
    salePrice: 1500,
    saleCurrency: 'USD',
    stock: 10,
    codes: [
      {
        code: 'TEST-001',
        type: 'MAIN',
        isMain: true
      }
    ]
  }
}

describe('Validación de creación de productos', () => {
  const validCases = [
    ['Producto normal', {}],
    ['Precios en cero', { costPrice: 0, salePrice: 0 }],
    ['Stock negativo', { stock: -10 }],
    ['Stock fraccionario', { stock: 2.75 }],
    ['Stock en cero', { stock: 0 }]
  ] as const

  for (const [name, changes] of validCases) {
    test(name, () => {
      expect(validateProductCreation({
        ...createPayload(),
        ...changes
      }).success).toBe(true)
    })
  }

  const invalidCases = [
    ['ID inválido', { id: '123' }],
    ['ID ausente', { id: undefined }],
    ['Título vacío', { title: '' }],
    ['Título con espacios', { title: '   ' }],
    ['Título ausente', { title: undefined }],
    ['Costo negativo', { costPrice: -1 }],
    ['Venta negativa', { salePrice: -1 }],
    ['Precio fraccionario', { salePrice: 10.5 }],
    ['Precio como texto', { salePrice: '100' }],
    ['Precio inseguro', { salePrice: Number.MAX_SAFE_INTEGER + 1 }],
    ['Moneda inválida', { costCurrency: 'ARS' }],
    ['Stock infinito', { stock: Infinity }],
    ['Stock inválido', { stock: NaN }],
    ['Campo desconocido', { active: true }],
    ['Sin códigos', { codes: [] }],
    ['Códigos ausentes', { codes: undefined }]
  ] as const

  for (const [name, changes] of invalidCases) {
    test(name, () => {
      expect(validateProductCreation({
        ...createPayload(),
        ...changes
      }).success).toBe(false)
    })
  }

  test('Rechaza códigos vacíos', () => {
    const payload = createPayload()
    payload.codes[0]!.code = ' '

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza tipos de código inválidos', () => {
    const payload = createPayload()
    payload.codes[0]!.type = 'INVALID'

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza códigos repetidos', () => {
    const payload = createPayload()

    payload.codes.push({
      ...payload.codes[0]!,
      code: ' TEST-001 ',
      type: 'BARCODE_INTERNAL',
      isMain: false
    })

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza múltiples códigos principales', () => {
    const payload = createPayload()

    payload.codes.push({
      ...payload.codes[0]!,
      code: 'TEST-002'
    })

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza códigos secundarios sin principal', () => {
    const payload = createPayload()
    payload.codes[0]!.type = 'BARCODE_INTERNAL'
    payload.codes[0]!.isMain = false

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza un principal con tipo secundario', () => {
    const payload = createPayload()
    payload.codes[0]!.type = 'BARCODE_INTERNAL'

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Rechaza un código MAIN como secundario', () => {
    const payload = createPayload()

    payload.codes.push({
      code: 'TEST-002',
      type: 'MAIN',
      isMain: false
    })

    expect(validateProductCreation(payload).success).toBe(false)
  })

  test('Permite un principal con múltiples secundarios', () => {
    const payload = createPayload()

    payload.codes.push(
      { code: 'TEST-002', type: 'BARCODE_INTERNAL', isMain: false },
      { code: 'TEST-003', type: 'BARCODE_PROVIDER', isMain: false },
      { code: 'TEST-004', type: 'QR_INTERNAL', isMain: false }
    )

    expect(validateProductCreation(payload).success).toBe(true)
  })

  test('Rechaza un productId enviado dentro de un código', () => {
    const payload = createPayload()

    const codes = [{
      ...payload.codes[0]!,
      productId: crypto.randomUUID()
    }]

    expect(validateProductCreation({
      ...payload,
      codes
    }).success).toBe(false)
  })

  test('Normaliza los campos de texto', () => {
    const payload = createPayload()
    payload.title = ' Producto de prueba '

    const result = validateProductCreation(payload)

    expect(result.success).toBe(true)

    if (result.success) {
      expect(result.data.title).toBe('Producto de prueba')
      expect(result.data.subtitle).toBe('')
      expect(result.data.brand).toBe('')
    }
  })
})
