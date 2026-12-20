export type CreditStatus = 'active' | 'finished'

export type InstallmentStatus = 'pending' | 'paid'

export interface Credit {
  id: string
  name: string
  /** Monto original de la compra en cuotas. */
  totalAmount: number
  installmentCount: number
  firstPaymentYear: number
  firstPaymentMonth: number
  notes: string | null
  /** Versión optimista usada por las RPC para evitar sobrescrituras. */
  version: number
  createdAt: string
  updatedAt: string
}

export interface CreditInstallment {
  id: string
  creditId: string
  number: number
  year: number
  month: number
  amount: number
  status: InstallmentStatus
  paidAt: string | null
  /** Mes al que está vinculada la cuota; `null` si el mes aún no existe. */
  monthId: string | null
}

/** Datos editables de un crédito. */
export interface CreditInput {
  name: string
  totalAmount: number
  installmentCount: number
  firstPaymentYear: number
  firstPaymentMonth: number
  notes: string | null
}

export interface CreditSummary {
  status: CreditStatus
  totalAmount: number
  installmentCount: number
  paidCount: number
  pendingCount: number
  paidAmount: number
  pendingAmount: number
  /** Porcentaje entero de cuotas pagadas. */
  progress: number
  lastYear: number
  lastMonth: number
}

/** Cuota calculada localmente antes de guardar el crédito. */
export interface CreditScheduleSlot {
  number: number
  year: number
  month: number
  amount: number
  /** Indica si el mes de la cuota ya existe en la cuenta. */
  exists: boolean
}
