'use client'

import * as React from 'react'
import { CalendarDays, CreditCard, Wallet } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MoneyInput } from '@/features/shared/components/money-input'
import { formatCurrency, monthLabel } from '@/features/shared/lib/format'
import { useFinance } from '@/features/store/finance-provider'
import type { DebtInput } from '@/features/debts/types'
import type { Month } from '@/features/months/types'
import { cn } from '@/lib/utils'

const EMPTY: DebtInput = { name: '', amount: 0, dueDate: null, notes: null }

export function DebtFormDialog({ open, onOpenChange, initialValue, onSubmit, mode, className, initialMonth, initialPaymentType = 'single', creditOnly = false }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValue?: DebtInput | null
  onSubmit: (value: DebtInput) => void
  mode: 'create' | 'edit'
  className?: string
  initialMonth?: Month | null
  initialPaymentType?: 'single' | 'credit'
  creditOnly?: boolean
}) {
  const { months, activeMonth } = useFinance()
  const [value, setValue] = React.useState<DebtInput>(EMPTY)
  const [paymentType, setPaymentType] = React.useState<'single' | 'credit'>(initialPaymentType)
  const [count, setCount] = React.useState(3)
  const [firstMonth, setFirstMonth] = React.useState('')
  const [confirming, setConfirming] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (open) {
      const date = new Date()
      const month = initialMonth ?? activeMonth
      setValue(initialValue ?? EMPTY)
      setPaymentType(initialPaymentType)
      setCount(3)
      setFirstMonth(`${month?.year ?? date.getFullYear()}-${String(month?.month ?? date.getMonth() + 1).padStart(2, '0')}`)
      setConfirming(false)
      setError(null)
    }
  }, [open, initialValue, initialPaymentType, initialMonth, activeMonth])

  const schedule = React.useMemo(() => {
    const match = /^(\d{4})-(\d{2})$/.exec(firstMonth)
    if (!match) return []
    const year = Number(match[1])
    const month = Number(match[2])
    if (month < 1 || month > 12) return []
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(year, month - 1 + index, 1)
      const amount = Math.floor(value.amount / count) + (index < value.amount % count ? 1 : 0)
      return { year: date.getFullYear(), month: date.getMonth() + 1, amount, exists: months.some((m) => m.year === date.getFullYear() && m.month === date.getMonth() + 1) }
    })
  }, [firstMonth, count, months, value.amount])

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!value.name.trim()) return setError('Ingresa un nombre para la deuda.')
    if (!Number.isSafeInteger(value.amount) || value.amount <= 0) return setError('El monto debe ser mayor a cero.')
    if (paymentType === 'credit') {
      if (!schedule.length) return setError('Selecciona el mes del primer pago.')
      if (value.amount < count) return setError('El monto debe permitir al menos un peso por cuota.')
      setError(null)
      setConfirming(true)
      return
    }
    onSubmit({ name: value.name.trim(), amount: value.amount, dueDate: value.dueDate || null, notes: value.notes?.trim() || null })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(className, 'credit-dialog')}>
        {confirming ? (
          <>
            <DialogHeader>
              <span className="credit-icon" aria-hidden="true"><CalendarDays /></span>
              <DialogTitle>{schedule.some((item) => !item.exists) ? 'Meses no creados' : 'Cuotas programadas'}</DialogTitle>
              <DialogDescription>Revisa los meses de este crédito. Esta es una vista previa: todavía no se crearán meses ni se guardará el crédito.</DialogDescription>
            </DialogHeader>
            <div className="credit-schedule">
              {schedule.map((item, index) => <div className="credit-schedule-row" key={`${item.year}-${item.month}`}><CalendarDays className="size-5 shrink-0 text-primary" /><div className="min-w-0 flex-1"><strong>{monthLabel(item.month, item.year)}</strong><p>Cuota {index + 1}/{count} · {formatCurrency(item.amount)}</p></div><span className={cn('credit-month-status', item.exists && 'credit-month-status-existing')}>{item.exists ? 'Existente' : 'No creado'}</span></div>)}
            </div>
            <p className="credit-notice" role="status">Guardar créditos y crear meses estará disponible después de preparar la base de datos. No se han modificado tus datos.</p>
            <div className="flex flex-col gap-2"><Button type="button" className="dashboard-home-cta" disabled>Crear meses y guardar crédito</Button><Button type="button" variant="outline" disabled>Guardar cuotas programadas</Button><Button type="button" variant="ghost" onClick={() => setConfirming(false)}>Volver al formulario</Button></div>
          </>
        ) : (
          <>
            <DialogHeader><DialogTitle>{creditOnly ? 'Nuevo crédito' : mode === 'create' ? 'Agregar deuda' : 'Editar deuda'}</DialogTitle><DialogDescription>{creditOnly ? 'Revisa cómo se distribuirá tu compra en cuotas.' : mode === 'create' ? 'Registra una deuda para este mes.' : 'Modifica los datos de esta deuda.'}</DialogDescription></DialogHeader>
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {mode === 'create' && !creditOnly && <fieldset className="flex flex-col gap-2"><legend className="mb-2 text-sm font-medium">Tipo de pago</legend><div className="credit-payment-types"><button type="button" aria-pressed={paymentType === 'single'} onClick={() => setPaymentType('single')}><Wallet /> Pago único</button><button type="button" aria-pressed={paymentType === 'credit'} onClick={() => setPaymentType('credit')}><CreditCard /> Crédito en cuotas</button></div></fieldset>}
              <div className="grid gap-1.5"><Label htmlFor="debt-name">Nombre</Label><Input id="debt-name" autoFocus placeholder="Ej: Arriendo, Tarjeta de crédito…" value={value.name} onChange={(e) => setValue((v) => ({ ...v, name: e.target.value }))} /></div>
              <div className={cn('grid gap-4', paymentType === 'single' && 'sm:grid-cols-2')}><div className="grid gap-1.5"><Label htmlFor="debt-amount">{paymentType === 'credit' ? 'Monto total' : 'Monto'}</Label><MoneyInput id="debt-amount" value={value.amount} onValueChange={(amount) => setValue((v) => ({ ...v, amount }))} /></div>{paymentType === 'single' && <div className="grid gap-1.5"><Label htmlFor="debt-date">Fecha de vencimiento</Label><Input id="debt-date" type="date" value={value.dueDate ?? ''} onChange={(e) => setValue((v) => ({ ...v, dueDate: e.target.value || null }))} /></div>}</div>
              {paymentType === 'credit' && <><div className="grid grid-cols-2 gap-3"><div className="grid gap-1.5"><Label htmlFor="credit-count">Cantidad de cuotas</Label><select id="credit-count" className="credit-select" value={count} onChange={(e) => setCount(Number(e.target.value))}>{Array.from({ length: 47 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n}</option>)}</select></div><div className="grid min-w-0 gap-1.5"><Label htmlFor="credit-first-month">Primer pago</Label><Input id="credit-first-month" type="month" value={firstMonth} onChange={(e) => setFirstMonth(e.target.value)} /></div></div><div className="credit-monthly"><span><CalendarDays className="size-4" /> Valor mensual aproximado</span><strong>{formatCurrency(value.amount / count)}</strong></div><div className="flex items-center justify-between gap-3"><strong>Vista previa de cuotas</strong><span className="text-sm text-muted-foreground">{count} pagos</span></div><div className="credit-schedule credit-schedule-preview">{schedule.map((item, index) => <div className="credit-schedule-row" key={`${item.year}-${item.month}`}><span className="credit-number">{index + 1}</span><div className="min-w-0 flex-1"><strong>{monthLabel(item.month, item.year)}</strong><p>Cuota {index + 1}/{count}</p></div><strong>{formatCurrency(item.amount)}</strong></div>)}</div></>}
              <div className="grid gap-1.5"><Label htmlFor="debt-notes">Notas (opcional)</Label><textarea id="debt-notes" rows={2} placeholder="Detalle adicional…" value={value.notes ?? ''} onChange={(e) => setValue((v) => ({ ...v, notes: e.target.value }))} className="w-full resize-none rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30" /></div>
              {error && <p className="text-sm text-negative" role="alert">{error}</p>}
              {paymentType === 'credit' && <p className="text-sm text-muted-foreground">Vista previa: aún no se guardarán créditos ni se crearán meses.</p>}
              <div className="flex justify-end gap-2"><Button type="button" variant="outline" size="lg" onClick={() => onOpenChange(false)}>Cancelar</Button><Button type="submit" size="lg">{paymentType === 'credit' ? 'Revisar cuotas' : mode === 'create' ? 'Agregar' : 'Guardar cambios'}</Button></div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
