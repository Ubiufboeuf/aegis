export const SALE_STATUS = ['COMPLETED', 'PENDING', 'CANCELLED'] as const
export const SALE_PAYMENT_STATUS = ['PAID', 'UNPAID', 'PARTIALLY_PAID'] as const
export const SALE_DOCUMENT_TYPE = ['RECEIPT', 'INVOICE'] as const
export const SALE_TYPE = ['IMMEDIATE', 'CREDIT'] as const
export const DEFAULT_IVA_RATE = 22
export const SALE_INCLUDE = {
  payments: false,
  details: false
}

export const SALE_DOCUMENT_CONFIG = {
  RECEIPT: {
    name: 'Ticket',
    code: '102'
  },
  INVOICE: {
    name: 'Factura',
    code: '111'
  }
} as const

export const DISCOUNT_TYPES = ['%', '$'] as const
