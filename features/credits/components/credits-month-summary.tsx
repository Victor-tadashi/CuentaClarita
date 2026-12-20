'use client'

import Link from 'next/link'
import { ChevronRight, CreditCard } from 'lucide-react'
import { Amount } from '@/features/shared/components/amount'
import { useFinance } from '@/features/store/finance-provider'

function plural(count: number, singular: string, pluralForm: string) {
  return count === 1 ? singular : pluralForm
}

export function CreditsMonthSummary({ monthId }: { monthId: string }) {
  const { getMonthInstallments } = useFinance()
  const installments = getMonthInstallments(monthId)
  const paidCount = installments.filter((item) => item.status === 'paid').length
  const pendingAmount = installments
    .filter((item) => item.status === 'pending')
    .reduce((sum, item) => sum + item.amount, 0)

  const detail =
    installments.length === 0
      ? 'Este mes no tiene cuotas de crédito.'
      : `${installments.length} ${plural(installments.length, 'cuota', 'cuotas')} del mes · ${paidCount} ${plural(paidCount, 'pagada', 'pagadas')} · Incluidas en el total de deudas`

  return (
    <section className="credits-month-summary" aria-label="Créditos del mes">
      <span className="credit-icon" aria-hidden="true">
        <CreditCard />
      </span>
      <div className="min-w-0 flex-1">
        <h2>Créditos del mes</h2>
        <p>{detail}</p>
      </div>
      {installments.length > 0 ? (
        <div className="credits-month-pending">
          <span>Cuotas pendientes del mes</span>
          <Amount value={pendingAmount} className="credits-month-pending-value" />
        </div>
      ) : null}
      <Link href="/creditos" className="credits-summary-link">
        <ChevronRight className="size-4" aria-hidden="true" /> Ver créditos
      </Link>
    </section>
  )
}
