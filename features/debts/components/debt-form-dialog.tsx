'use client'

import * as React from 'react'
import { CalendarDays, Check, CreditCard, Info, Wallet } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MoneyInput } from '@/features/shared/components/money-input'
import { formatCurrency, monthLabel } from '@/features/shared/lib/format'
import { useFinance, type CreditMutationOptions } from '@/features/store/finance-provider'
import {
  MAX_INSTALLMENTS,
  MIN_INSTALLMENTS,
  buildSchedule,
  formatMonthValue,
  hasMonth,
  parseMonthValue,
} from '@/features/credits/lib/schedule'
import type { DebtInput } from '@/features/debts/types'
import type { Credit, CreditInput, CreditScheduleSlot } from '@/features/credits/types'
import type { Month } from '@/features/months/types'
import { cn } from '@/lib/utils'

const EMPTY: DebtInput = { name: '', amount: 0, dueDate: null, notes: null }

export interface DebtFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (value: DebtInput) => void | Promise<void>
  /** Guarda un crédito en cuotas (crear o editar). */
  onSubmitCredit?: (input: CreditInput, options: CreditMutationOptions) => Promise<void>
  mode: 'create' | 'edit'
  className?: string
  initialMonth?: Month | null
  initialPaymentType?: 'single' | 'credit'
  creditOnly?: boolean
  initialValue?: DebtInput | null
  /** Crédito existente cuando se edita un crédito. */
  initialCredit?: Credit | null
}

function defaultPeriod(month?: Month | null) {
  if (month) return formatMonthValue(month.year, month.month)
  const today = new Date()
  return formatMonthValue(today.getFullYear(), today.getMonth() + 1)
}

function messageFrom(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

export function DebtFormDialog({
  open,
  onOpenChange,
  className,
  ...contentProps
}: DebtFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(className, 'credit-dialog')}>
        {open ? <DebtFormContent onOpenChange={onOpenChange} {...contentProps} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function DebtFormContent({
  onOpenChange,
  onSubmit,
  onSubmitCredit,
  mode,
  initialMonth,
  initialPaymentType = 'single',
  creditOnly = false,
  initialValue,
  initialCredit,
}: Omit<DebtFormDialogProps, 'open' | 'className'>) {
  const { months, activeMonth } = useFinance()
  const editingCredit = mode === 'edit' && initialCredit ? initialCredit : null
  const initialPeriod = defaultPeriod(initialMonth ?? activeMonth)

  const [value, setValue] = React.useState<DebtInput>(() => {
    if (editingCredit) {
      return {
        name: editingCredit.name,
        amount: editingCredit.totalAmount,
        dueDate: null,
        notes: editingCredit.notes,
      }
    }
    return initialValue ?? EMPTY
  })
  const [paymentType, setPaymentType] = React.useState<'single' | 'credit'>(
    () => (editingCredit || creditOnly || initialPaymentType === 'credit' ? 'credit' : 'single'),
  )
  const [count, setCount] = React.useState(() => editingCredit?.installmentCount ?? 3)
  const [firstMonth, setFirstMonth] = React.useState(() => {
    if (editingCredit) {
      return formatMonthValue(editingCredit.firstPaymentYear, editingCredit.firstPaymentMonth)
    }
    return initialPeriod
  })
  const [step, setStep] = React.useState<'form' | 'missing'>('form')
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const isCredit = paymentType === 'credit'

  const schedule = React.useMemo<CreditScheduleSlot[]>(() => {
    const parsed = parseMonthValue(firstMonth)
    if (!parsed) return []
    if (count < MIN_INSTALLMENTS || count > MAX_INSTALLMENTS) return []
    return buildSchedule(value.amount, count, parsed.year, parsed.month).map((slot) => ({
      ...slot,
      exists: hasMonth(months, slot.year, slot.month),
    }))
  }, [count, firstMonth, months, value.amount])

  const missingMonths = schedule.filter((item) => !item.exists)

  const title = editingCredit
    ? 'Editar crédito'
    : creditOnly
      ? 'Nuevo crédito'
      : mode === 'create'
        ? 'Agregar deuda'
        : 'Editar deuda'
  const description = editingCredit
    ? 'Modifica los datos de tu compra en cuotas.'
    : creditOnly
      ? 'Registra una compra en cuotas y revisa cómo se reparte en tus meses.'
      : mode === 'create'
        ? 'Registra una deuda para este mes.'
        : 'Modifica los datos de esta deuda.'

  const persistCredit = async (createMissingMonths: boolean) => {
    if (!onSubmitCredit) return
    const parsed = parseMonthValue(firstMonth)
    if (!parsed) return
    setSaving(true)
    setError(null)
    try {
      await onSubmitCredit(
        {
          name: value.name.trim(),
          totalAmount: value.amount,
          installmentCount: count,
          firstPaymentYear: parsed.year,
          firstPaymentMonth: parsed.month,
          notes: value.notes?.trim() || null,
        },
        { createMissingMonths },
      )
      onOpenChange(false)
    } catch (submitError) {
      setError(messageFrom(submitError, 'No pudimos guardar el crédito. Inténtalo nuevamente.'))
    } finally {
      setSaving(false)
    }
  }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (saving) return
    if (!value.name.trim()) {
      setError('Ingresa un nombre para la deuda.')
      return
    }
    if (!Number.isSafeInteger(value.amount) || value.amount <= 0) {
      setError('El monto debe ser mayor a cero.')
      return
    }
    setError(null)

    if (!isCredit && !editingCredit) {
      setSaving(true)
      try {
        await onSubmit({
          name: value.name.trim(),
          amount: value.amount,
          dueDate: value.dueDate || null,
          notes: value.notes?.trim() || null,
        })
        onOpenChange(false)
      } catch (submitError) {
        setError(messageFrom(submitError, 'No pudimos guardar la deuda. Inténtalo nuevamente.'))
      } finally {
        setSaving(false)
      }
      return
    }

    const parsed = parseMonthValue(firstMonth)
    if (!parsed) {
      setError('Selecciona el mes del primer pago.')
      return
    }
    if (count < MIN_INSTALLMENTS || count > MAX_INSTALLMENTS) {
      setError(`La cantidad de cuotas debe estar entre ${MIN_INSTALLMENTS} y ${MAX_INSTALLMENTS}.`)
      return
    }
    if (value.amount < count) {
      setError('El monto debe permitir al menos un peso por cuota.')
      return
    }
    if (!onSubmitCredit) {
      setError('El guardado de créditos no está disponible.')
      return
    }
    if (missingMonths.length > 0) {
      setStep('missing')
      return
    }
    await persistCredit(false)
  }

  if (step === 'missing') {
    return (
      <>
        <DialogHeader className="credit-missing-header">
          <span className="credit-icon" aria-hidden="true">
            <CalendarDays />
          </span>
          <DialogTitle>Meses no creados</DialogTitle>
          <DialogDescription>
            Este crédito contiene cuotas de meses que todavía no has creado. ¿Deseas crear los
            meses faltantes automáticamente?
          </DialogDescription>
        </DialogHeader>
        <div className="credit-schedule">
          {schedule.map((item) => (
            <div className="credit-schedule-row" key={`${item.year}-${item.month}`}>
              <CalendarDays className="size-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <strong>{monthLabel(item.month, item.year)}</strong>
                <p>
                  Cuota {item.number}/{count} · {formatCurrency(item.amount)}
                </p>
              </div>
              <span
                className={cn('credit-month-status', item.exists && 'credit-month-status-existing')}
              >
                {item.exists ? 'Existente' : 'No creado'}
              </span>
            </div>
          ))}
        </div>
        <p className="credit-notice">
          <Info className="size-4 shrink-0" aria-hidden="true" />
          Los meses nuevos se crearán sin finalizar el mes actual y con el sueldo pendiente de
          configurar.
        </p>
        {error ? (
          <p className="text-sm text-negative" role="alert">
            {error}
          </p>
        ) : null}
        <div className="credit-confirm-actions">
          <Button
            type="button"
            size="lg"
            className="credit-cta credit-confirm-primary"
            disabled={saving}
            onClick={() => void persistCredit(true)}
          >
            <CalendarDays data-icon="inline-start" />
            {saving ? 'Guardando...' : 'Crear meses y guardar crédito'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="credit-confirm-secondary"
            disabled={saving}
            onClick={() => void persistCredit(false)}
          >
            Guardar cuotas programadas
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            disabled={saving}
            onClick={() => setStep('form')}
          >
            Cancelar
          </Button>
        </div>
      </>
    )
  }

  const submitLabel = isCredit
    ? editingCredit
      ? 'Guardar cambios'
      : 'Guardar crédito'
    : mode === 'create'
      ? 'Agregar'
      : 'Guardar cambios'

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
        {mode === 'create' && !creditOnly ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">Tipo de pago</legend>
            <div className="credit-payment-types">
              <button type="button" aria-pressed={paymentType === 'single'} onClick={() => setPaymentType('single')}>
                <Wallet aria-hidden="true" /> Pago único
              </button>
              <button type="button" aria-pressed={paymentType === 'credit'} onClick={() => setPaymentType('credit')}>
                <CreditCard aria-hidden="true" /> Crédito en cuotas
                {paymentType === 'credit' ? <Check aria-hidden="true" /> : null}
              </button>
            </div>
          </fieldset>
        ) : null}

        <div className="grid gap-1.5">
          <Label htmlFor="debt-name">Nombre</Label>
          <Input
            id="debt-name"
            autoFocus
            placeholder="Ej: Arriendo, Tarjeta de crédito…"
            value={value.name}
            onChange={(e) => setValue((v) => ({ ...v, name: e.target.value }))}
          />
        </div>

        <div className={cn('grid gap-4', !isCredit && !editingCredit && 'sm:grid-cols-2')}>
          <div className="grid gap-1.5">
            <Label htmlFor="debt-amount">{isCredit ? 'Monto total' : 'Monto'}</Label>
            <MoneyInput
              id="debt-amount"
              value={value.amount}
              onValueChange={(amount) => setValue((v) => ({ ...v, amount }))}
            />
          </div>
          {!isCredit && !editingCredit ? (
            <div className="grid gap-1.5">
              <Label htmlFor="debt-date">Fecha de vencimiento</Label>
              <Input
                id="debt-date"
                type="date"
                value={value.dueDate ?? ''}
                onChange={(e) => setValue((v) => ({ ...v, dueDate: e.target.value || null }))}
              />
            </div>
          ) : null}
        </div>

        {isCredit || editingCredit ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="credit-count">Cantidad de cuotas</Label>
                <select
                  id="credit-count"
                  className="credit-select"
                  value={count}
                  onChange={(e) => setCount(Number(e.target.value))}
                >
                  {Array.from({ length: MAX_INSTALLMENTS - MIN_INSTALLMENTS + 1 }, (_, i) => i + MIN_INSTALLMENTS).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="credit-first-month">Primer pago</Label>
                <Input
                  id="credit-first-month"
                  type="month"
                  value={firstMonth}
                  onChange={(e) => setFirstMonth(e.target.value)}
                />
              </div>
            </div>
            <div className="credit-monthly">
              <span>
                <CalendarDays className="size-4" aria-hidden="true" /> Valor mensual aproximado
              </span>
              <strong>{formatCurrency(value.amount / count)}</strong>
            </div>
            <div className="flex items-center justify-between gap-3">
              <strong>Vista previa de cuotas</strong>
              <span className="text-sm text-muted-foreground">
                {count} {count === 1 ? 'pago' : 'pagos'}
              </span>
            </div>
            <div className="credit-schedule credit-schedule-preview">
              {schedule.map((item) => (
                <div className="credit-schedule-row" key={`${item.year}-${item.month}`}>
                  <span className="credit-number">{item.number}</span>
                  <div className="min-w-0 flex-1">
                    <strong>{monthLabel(item.month, item.year)}</strong>
                    <p>
                      Cuota {item.number}/{count}
                    </p>
                  </div>
                  <strong>{formatCurrency(item.amount)}</strong>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <div className="grid gap-1.5">
          <Label htmlFor="debt-notes">Notas (opcional)</Label>
          <textarea
            id="debt-notes"
            rows={2}
            placeholder="Detalle adicional…"
            value={value.notes ?? ''}
            onChange={(e) => setValue((v) => ({ ...v, notes: e.target.value }))}
            className="w-full resize-none rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          />
        </div>

        {error ? (
          <p className="text-sm text-negative" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="lg" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            type="submit"
            size="lg"
            className={cn((isCredit || editingCredit) && 'credit-cta')}
            disabled={saving}
          >
            {saving ? 'Guardando...' : submitLabel}
          </Button>
        </div>
      </form>
    </>
  )
}
