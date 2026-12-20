'use client'

import * as React from 'react'
import {
  CalendarDays,
  Check,
  ChevronDown,
  CreditCard as CreditCardIcon,
  MoreVertical,
  Pencil,
  Trash2,
} from 'lucide-react'
import { formatCurrency, monthLabel } from '@/features/shared/lib/format'
import type { Credit, CreditInstallment, CreditSummary } from '@/features/credits/types'

function CreditMenu({
  creditName,
  canModify,
  onEdit,
  onDelete,
}: {
  creditName: string
  canModify: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const containerRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (!open) return
    const handlePointer = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointer)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handlePointer)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  return (
    <div className="credit-menu-wrap" ref={containerRef}>
      <button
        type="button"
        className="credit-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Opciones de ${creditName}`}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreVertical className="size-5" aria-hidden="true" />
      </button>
      {open ? (
        <div className="credit-menu" role="menu" aria-label={`Opciones de ${creditName}`}>
          <button
            type="button"
            role="menuitem"
            disabled={!canModify}
            onClick={() => {
              setOpen(false)
              onEdit()
            }}
          >
            <Pencil className="size-4" aria-hidden="true" /> Editar crédito
          </button>
          <button
            type="button"
            role="menuitem"
            className="credit-menu-danger"
            disabled={!canModify}
            onClick={() => {
              setOpen(false)
              onDelete()
            }}
          >
            <Trash2 className="size-4" aria-hidden="true" /> Eliminar crédito
          </button>
          {!canModify ? (
            <p className="credit-menu-note">
              Desmarca las cuotas pagadas para editar o eliminar este crédito.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export function CreditCardItem({
  credit,
  summary,
  installments,
  busyInstallmentId,
  onEdit,
  onDelete,
  onTogglePaid,
}: {
  credit: Credit
  summary: CreditSummary
  installments: CreditInstallment[]
  busyInstallmentId: string | null
  onEdit: () => void
  onDelete: () => void
  onTogglePaid: (installment: CreditInstallment) => void
}) {
  const [expanded, setExpanded] = React.useState(false)
  const listId = `credit-installments-${credit.id}`
  const titleId = `credit-title-${credit.id}`
  const canModify = summary.paidCount === 0

  return (
    <article className="credit-panel" aria-labelledby={titleId}>
      <header className="credit-panel-header">
        <span className="credit-panel-icon" aria-hidden="true">
          <CreditCardIcon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="credit-panel-title">
            {credit.name}
          </h2>
          <p className="credit-panel-subtitle">
            {credit.installmentCount} cuotas · Total {formatCurrency(credit.totalAmount)}
          </p>
        </div>
        <span className="credit-status" data-status={summary.status}>
          {summary.status === 'active' ? 'Activo' : 'Finalizado'}
        </span>
        <CreditMenu creditName={credit.name} canModify={canModify} onEdit={onEdit} onDelete={onDelete} />
      </header>

      <div className="credit-progress">
        <div className="credit-progress-head">
          <span>Progreso del crédito</span>
          <strong>{summary.progress}%</strong>
        </div>
        <div
          className="credit-progress-track"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={summary.progress}
          aria-label={`Progreso de ${credit.name}`}
        >
          <span style={{ width: `${summary.progress}%` }} />
        </div>
      </div>

      <dl className="credit-panel-grid">
        <div>
          <dt>Cuotas pagadas</dt>
          <dd>
            {summary.paidCount} de {summary.installmentCount}
          </dd>
        </div>
        <div>
          <dt>Cuotas restantes</dt>
          <dd>{summary.pendingCount}</dd>
        </div>
        <div>
          <dt>Monto pagado</dt>
          <dd className="credit-panel-positive">{formatCurrency(summary.paidAmount)}</dd>
        </div>
        <div>
          <dt>Saldo pendiente</dt>
          <dd>{formatCurrency(summary.pendingAmount)}</dd>
        </div>
      </dl>

      <div className="credit-panel-last">
        <span className="credit-panel-last-label">
          <CalendarDays className="size-4" aria-hidden="true" /> Última cuota
        </span>
        <strong>
          {summary.lastYear && summary.lastMonth
            ? monthLabel(summary.lastMonth, summary.lastYear)
            : '—'}
        </strong>
      </div>

      <button
        type="button"
        className="credit-panel-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? 'Ocultar detalle' : 'Ver detalle de cuotas'}
        <ChevronDown className="size-4" data-open={expanded} aria-hidden="true" />
      </button>

      {expanded ? (
        <ul className="credit-installment-list" id={listId}>
          {installments.map((installment) => {
            const paid = installment.status === 'paid'
            const busy = busyInstallmentId === installment.id
            return (
              <li key={installment.id} className="credit-installment-row">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={paid}
                  aria-label={`Cuota ${installment.number} de ${credit.name}: ${paid ? 'pagada' : 'pendiente'}`}
                  className="credit-installment-check"
                  data-status={installment.status}
                  disabled={busy}
                  onClick={() => onTogglePaid(installment)}
                >
                  {paid ? <Check className="size-4" aria-hidden="true" /> : null}
                </button>
                <div className="min-w-0 flex-1">
                  <strong>
                    Cuota {installment.number}/{credit.installmentCount}
                  </strong>
                  <p>
                    {monthLabel(installment.month, installment.year)}
                    {installment.monthId === null ? ' · Mes no creado' : ''}
                  </p>
                </div>
                <div className="credit-installment-amount">
                  <strong>{formatCurrency(installment.amount)}</strong>
                  <p data-status={installment.status}>{paid ? 'Pagada' : 'Pendiente'}</p>
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
    </article>
  )
}
