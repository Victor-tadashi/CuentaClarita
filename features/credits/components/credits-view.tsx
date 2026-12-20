'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Check, Clock3, CreditCard, Plus, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/features/shared/components/confirm-dialog'
import { DebtFormDialog } from '@/features/debts/components/debt-form-dialog'
import { CreditCardItem } from '@/features/credits/components/credit-card'
import { formatCurrency } from '@/features/shared/lib/format'
import { useFinance } from '@/features/store/finance-provider'
import type { Credit, CreditInstallment } from '@/features/credits/types'

type CreditFilter = 'all' | 'active' | 'finished'

const FILTERS: { value: CreditFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'active', label: 'Activos' },
  { value: 'finished', label: 'Finalizados' },
]

const STAT_CARDS = [
  { key: 'active', title: 'Créditos activos', subtitle: 'Compras en curso', icon: CreditCard, tone: 'blue' },
  { key: 'total', title: 'Total en créditos', subtitle: 'Monto original', icon: Wallet, tone: 'violet' },
  { key: 'paid', title: 'Total pagado', subtitle: 'Cuotas registradas', icon: Check, tone: 'green' },
  { key: 'pending', title: 'Saldo pendiente', subtitle: 'Por pagar', icon: Clock3, tone: 'red' },
] as const

export function CreditsView() {
  const {
    loaded,
    loadingError,
    loadingMessage,
    retryLoad,
    syncError,
    retrySync,
    activeMonth,
    sortedCredits,
    getCreditSummary,
    getCreditInstallments,
    createCredit,
    updateCredit,
    deleteCredit,
    setInstallmentPaid,
  } = useFinance()
  const [createOpen, setCreateOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<Credit | null>(null)
  const [pendingDelete, setPendingDelete] = React.useState<Credit | null>(null)
  const [filter, setFilter] = React.useState<CreditFilter>('all')
  const [busyInstallmentId, setBusyInstallmentId] = React.useState<string | null>(null)

  if (!loaded) {
    return (
      <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">
        {loadingMessage ?? 'Cargando tus finanzas...'}
      </div>
    )
  }

  if (loadingError) {
    return (
      <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-center">
        <p className="text-sm text-destructive">{loadingError}</p>
        <Button variant="outline" onClick={retryLoad}>
          Reintentar
        </Button>
      </div>
    )
  }

  const summaries = new Map(sortedCredits.map((credit) => [credit.id, getCreditSummary(credit.id)]))
  const totals = { active: 0, total: 0, paid: 0, pending: 0 }
  for (const summary of summaries.values()) {
    if (summary.status === 'active') totals.active += 1
    totals.total += summary.totalAmount
    totals.paid += summary.paidAmount
    totals.pending += summary.pendingAmount
  }

  const statValues: Record<(typeof STAT_CARDS)[number]['key'], { display: string; tone?: 'green' | 'red' }> = {
    active: { display: String(totals.active) },
    total: { display: formatCurrency(totals.total) },
    paid: { display: formatCurrency(totals.paid), tone: 'green' },
    pending: { display: formatCurrency(totals.pending), tone: 'red' },
  }

  const visibleCredits = sortedCredits.filter((credit) => {
    if (filter === 'all') return true
    return summaries.get(credit.id)?.status === filter
  })

  const handleTogglePaid = async (installment: CreditInstallment) => {
    const wasPaid = installment.status === 'paid'
    setBusyInstallmentId(installment.id)
    try {
      await setInstallmentPaid(installment.id, !wasPaid)
      toast.success(wasPaid ? 'Cuota marcada como pendiente.' : 'Cuota marcada como pagada.')
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'No pudimos actualizar la cuota.',
      )
    } finally {
      setBusyInstallmentId(null)
    }
  }

  return (
    <div className="credits-page">
      <header className="credits-header">
        <div className="credits-title-group">
          <span className="credit-icon" aria-hidden="true">
            <CreditCard />
          </span>
          <div>
            <h1>Mis créditos</h1>
            <p>Administra tus compras en cuotas.</p>
          </div>
        </div>
        <Button size="lg" className="credit-cta credits-new" onClick={() => setCreateOpen(true)}>
          <Plus data-icon="inline-start" /> Nuevo crédito
        </Button>
      </header>

      {syncError ? (
        <div
          className="flex items-center justify-between gap-3 rounded-lg border border-negative/30 bg-negative/10 p-3 text-sm text-negative"
          role="alert"
        >
          <span>{syncError}</span>
          <Button variant="outline" size="sm" onClick={retrySync}>
            Reintentar
          </Button>
        </div>
      ) : null}

      <section className="credits-stats" aria-label="Resumen de créditos">
        {STAT_CARDS.map(({ key, title, subtitle, icon: Icon, tone }) => (
          <article className="credits-stat" key={key}>
            <span className="credits-stat-icon" data-tone={tone}>
              <Icon />
            </span>
            <div className="min-w-0">
              <p>{title}</p>
              <strong data-tone={statValues[key].tone}>{statValues[key].display}</strong>
              <small>{subtitle}</small>
            </div>
          </article>
        ))}
      </section>

      <div className="credit-filters" role="group" aria-label="Filtrar créditos">
        {FILTERS.map((item) => (
          <button
            type="button"
            key={item.value}
            aria-pressed={filter === item.value}
            onClick={() => setFilter(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {sortedCredits.length === 0 ? (
        <section className="credit-empty">
          <span className="credit-icon" aria-hidden="true">
            <CreditCard />
          </span>
          <h2>Aún no tienes créditos</h2>
          <p>
            Registra una compra en cuotas y CuentaClarita repartirá automáticamente las cuotas
            entre tus meses.
          </p>
          <Button className="credit-cta" onClick={() => setCreateOpen(true)}>
            <Plus data-icon="inline-start" /> Nuevo crédito
          </Button>
        </section>
      ) : visibleCredits.length === 0 ? (
        <section className="credit-empty credit-empty-compact">
          <h2>No hay créditos {filter === 'active' ? 'activos' : 'finalizados'}</h2>
          <p>Prueba con otro filtro para ver el resto de tus créditos.</p>
        </section>
      ) : (
        <div className="credit-grid">
          {visibleCredits.map((credit) => (
            <CreditCardItem
              key={credit.id}
              credit={credit}
              summary={summaries.get(credit.id)!}
              installments={getCreditInstallments(credit.id)}
              busyInstallmentId={busyInstallmentId}
              onEdit={() => setEditing(credit)}
              onDelete={() => setPendingDelete(credit)}
              onTogglePaid={handleTogglePaid}
            />
          ))}
        </div>
      )}

      <DebtFormDialog
        className="dashboard-home-dialog"
        open={createOpen}
        onOpenChange={setCreateOpen}
        mode="create"
        initialMonth={activeMonth}
        initialPaymentType="credit"
        creditOnly
        onSubmit={() => {}}
        onSubmitCredit={async (input, options) => {
          await createCredit(input, options)
          toast.success('Crédito guardado.')
          setFilter('all')
        }}
      />

      <DebtFormDialog
        className="dashboard-home-dialog"
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null)
        }}
        mode="edit"
        creditOnly
        initialMonth={activeMonth}
        initialCredit={editing}
        onSubmit={() => {}}
        onSubmitCredit={async (input, options) => {
          if (!editing) return
          await updateCredit(editing.id, editing.version, input, options)
          toast.success('Crédito actualizado.')
        }}
      />

      <ConfirmDialog
        className="dashboard-home-dialog"
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title="Eliminar crédito"
        description={
          pendingDelete
            ? `¿Seguro que quieres eliminar "${pendingDelete.name}"? Sus cuotas dejarán de aparecer en tus meses. Esta acción no se puede deshacer.`
            : undefined
        }
        onConfirm={async () => {
          if (!pendingDelete) return
          try {
            await deleteCredit(pendingDelete.id, pendingDelete.version)
            toast.success('Crédito eliminado.')
          } catch (error) {
            toast.error(
              error instanceof Error && error.message
                ? error.message
                : 'No pudimos eliminar el crédito.',
            )
          }
        }}
      />
    </div>
  )
}
