'use client'

import * as React from 'react'
import { Check, Clock3, CreditCard, Plus, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DebtFormDialog } from '@/features/debts/components/debt-form-dialog'
import { useFinance } from '@/features/store/finance-provider'

const summaries = [
  { title: 'Créditos activos', subtitle: 'Compras en curso', icon: CreditCard, tone: 'blue' },
  { title: 'Total en créditos', subtitle: 'Monto original', icon: Wallet, tone: 'violet' },
  { title: 'Total pagado', subtitle: 'Cuotas registradas', icon: Check, tone: 'green' },
  { title: 'Saldo pendiente', subtitle: 'Por pagar', icon: Clock3, tone: 'red' },
] as const

export function CreditsView() {
  const { loaded, loadingError, loadingMessage, retryLoad, activeMonth } = useFinance()
  const [open, setOpen] = React.useState(false)
  const [filter, setFilter] = React.useState('Todos')

  if (!loaded) return <div className="flex min-h-48 items-center justify-center text-sm text-muted-foreground">{loadingMessage ?? 'Cargando tus finanzas...'}</div>
  if (loadingError) return <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-center"><p className="text-sm text-destructive">{loadingError}</p><Button variant="outline" onClick={retryLoad}>Reintentar</Button></div>

  return <div className="credits-page">
    <header className="credits-header"><div className="credits-title-group"><span className="credit-icon" aria-hidden="true"><CreditCard /></span><div><h1>Mis créditos</h1><p>Administra tus compras en cuotas.</p></div></div><Button size="lg" className="dashboard-home-cta credits-new" onClick={() => setOpen(true)}><Plus data-icon="inline-start" /> Nuevo crédito</Button></header>
    <section className="credits-stats" aria-label="Resumen de créditos">{summaries.map(({ title, subtitle, icon: Icon, tone }) => <article className="credits-stat" key={title}><span className="credits-stat-icon" data-tone={tone}><Icon /></span><div><p>{title}</p><strong aria-label="No disponible">—</strong><small>{subtitle}</small></div></article>)}</section>
    <div className="credit-filters" role="group" aria-label="Filtrar créditos">{['Todos', 'Activos', 'Finalizados'].map((item) => <button type="button" key={item} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div>
    <section className="credit-empty"><span className="credit-icon" aria-hidden="true"><CreditCard /></span><h2>Prepara tus compras en cuotas</h2><p>Explora el formulario y la vista previa de cuotas. El guardado de créditos estará disponible después de preparar la base de datos.</p><Button className="dashboard-home-cta" onClick={() => setOpen(true)}><Plus data-icon="inline-start" /> Nuevo crédito</Button></section>
    <DebtFormDialog className="dashboard-home-dialog" open={open} onOpenChange={setOpen} mode="create" initialMonth={activeMonth} initialPaymentType="credit" creditOnly onSubmit={() => {}} />
  </div>
}
