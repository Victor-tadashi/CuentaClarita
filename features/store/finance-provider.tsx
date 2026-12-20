'use client'

import * as React from 'react'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/features/auth/auth-provider'
import type { Month, NewMonthInput } from '@/features/months/types'
import type { Debt, DebtInput } from '@/features/debts/types'
import type { Credit, CreditInput, CreditInstallment, CreditSummary } from '@/features/credits/types'
import { buildSchedule } from '@/features/credits/lib/schedule'
import { createId } from '@/features/shared/lib/format'
import { EMPTY_DATA, type FinanceData } from '@/features/store/finance-repository'

export interface MonthSummary {
  salary: number
  totalDebts: number
  available: number
  debtCount: number
  salaryConfigured: boolean
}

export interface CreditMutationOptions {
  /** Crea automáticamente los meses del cronograma que todavía no existen. */
  createMissingMonths: boolean
}

interface FinanceContextValue {
  loaded: boolean
  loadingError: string | null
  loadingMessage: string | null
  syncError: string | null
  retryLoad: () => void
  retrySync: () => void
  months: Month[]
  activeMonth: Month | null
  /** Meses ordenados del más reciente al más antiguo. */
  sortedMonths: Month[]
  getMonth: (monthId: string) => Month | undefined
  getMonthDebts: (monthId: string) => Debt[]
  getMonthSummary: (monthId: string) => MonthSummary
  /** Deudas del mes más reciente, útiles para importarlas al crear un mes. */
  getLatestDebts: () => DebtInput[]
  createMonth: (input: NewMonthInput, debts: DebtInput[]) => Promise<Month>
  updateSalary: (monthId: string, salary: number) => Promise<void>
  deleteMonth: (monthId: string) => Promise<void>
  addDebt: (monthId: string, input: DebtInput) => Promise<void>
  updateDebt: (debtId: string, input: DebtInput) => Promise<void>
  deleteDebt: (debtId: string) => Promise<void>
  /** Créditos ordenados del más reciente al más antiguo. */
  sortedCredits: Credit[]
  getCredit: (creditId: string) => Credit | undefined
  getCreditInstallments: (creditId: string) => CreditInstallment[]
  getInstallment: (installmentId: string) => CreditInstallment | undefined
  getCreditSummary: (creditId: string) => CreditSummary
  /** Cuotas de crédito vinculadas a un mes, ordenadas por número de cuota. */
  getMonthInstallments: (monthId: string) => CreditInstallment[]
  createCredit: (input: CreditInput, options: CreditMutationOptions) => Promise<void>
  updateCredit: (
    creditId: string,
    expectedVersion: number,
    input: CreditInput,
    options: CreditMutationOptions,
  ) => Promise<void>
  deleteCredit: (creditId: string, expectedVersion: number) => Promise<void>
  setInstallmentPaid: (installmentId: string, paid: boolean) => Promise<void>
}

const FinanceContext = React.createContext<FinanceContextValue | null>(null)

interface RawMonth {
  id: string
  year: number
  month: number
  salary: number | string
  status: 'active' | 'finished'
  salary_configured: boolean | null
  created_at: string
  updated_at: string
}

interface RawDebt {
  id: string
  month_id: string
  name: string
  amount: number | string
  due_date: string | null
  notes: string | null
  installment_id: string | null
  created_at: string
  updated_at: string
}

interface RawCredit {
  id: string
  name: string
  total_amount: number | string
  installment_count: number
  first_payment_year: number
  first_payment_month: number
  notes: string | null
  version: number
  created_at: string
  updated_at: string
}

interface RawInstallment {
  id: string
  credit_id: string
  installment_number: number
  year: number
  month: number
  amount: number | string
  status: 'pending' | 'paid'
  paid_at: string | null
  month_id: string | null
}

const KNOWN_ERROR_MESSAGES: Record<string, string> = {
  credit_has_payments:
    'Este crédito ya tiene cuotas pagadas. Desmarca los pagos antes de modificarlo.',
  version_conflict: 'El crédito cambió en otra sesión. Recarga la página e inténtalo nuevamente.',
  credit_not_found: 'El crédito ya no existe. Recarga la página.',
  month_has_credit_installments:
    'Este mes tiene cuotas de crédito asociadas. Elimina primero el crédito correspondiente.',
  installment_debt_locked:
    'Las cuotas de crédito se administran desde Créditos y no se pueden editar como deudas.',
  installment_not_found: 'La cuota ya no existe. Recarga la página.',
  already_paid: 'La cuota ya estaba marcada como pagada.',
  not_paid: 'La cuota no está marcada como pagada.',
  forbidden: 'No tienes permiso para modificar este elemento.',
}

function describeError(error: unknown, fallback: string) {
  const raw = (error as { message?: string } | null)?.message?.toLowerCase() ?? ''
  for (const [code, message] of Object.entries(KNOWN_ERROR_MESSAGES)) {
    if (raw.includes(code)) return message
  }
  return fallback
}

function compareMonthsDesc(a: Month, b: Month) {
  if (a.year !== b.year) return b.year - a.year
  return b.month - a.month
}

function getCalendarCurrentPeriod(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date)
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const month = Number(parts.find((part) => part.type === 'month')?.value)
  return { year, month }
}

function compareMonthToPeriod(month: Month, period: { year: number; month: number }) {
  if (month.year !== period.year) return month.year - period.year
  return month.month - period.month
}

export type CalendarMonthStatus = 'current' | 'future' | 'finished'

export function getCalendarMonthStatus(month: Month, date = new Date()): CalendarMonthStatus {
  const period = getCalendarCurrentPeriod(date)
  const comparison = compareMonthToPeriod(month, period)
  if (comparison === 0) return 'current'
  return comparison > 0 ? 'future' : 'finished'
}

function selectCalendarMonth(months: Month[]) {
  const period = getCalendarCurrentPeriod()
  return months.find((month) => compareMonthToPeriod(month, period) === 0)
    ?? [...months]
      .filter((month) => compareMonthToPeriod(month, period) < 0)
      .sort(compareMonthsDesc)[0]
    ?? null
}

function isJwtTimingError(error: unknown) {
  const value = error as { code?: string; message?: string } | null
  const message = value?.message?.toLowerCase() ?? ''
  return value?.code === 'PGRST303' || message.includes('jwt issued at future') || message.includes('jwt') && message.includes('future')
}

function isNetworkError(error: unknown) {
  if (isJwtTimingError(error)) return false
  const value = error as { code?: string; message?: string } | null
  const message = value?.message?.toLowerCase() ?? ''
  return value?.code === 'ECONNABORTED' || message.includes('network') || message.includes('timeout') || message.includes('fetch failed')
}

async function wait(milliseconds: number) {
  await new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds))
}

async function loadFinanceQueries(client: ReturnType<typeof createClient>, userId: string) {
  const [
    { data: remoteMonths, error: monthsError },
    { data: remoteDebts, error: debtsError },
    { data: remoteCredits, error: creditsError },
    { data: remoteInstallments, error: installmentsError },
  ] = await Promise.all([
    client.from('months').select('id, year, month, salary, status, salary_configured, created_at, updated_at').eq('user_id', userId).order('year', { ascending: false }).order('month', { ascending: false }),
    client.from('debts').select('id, month_id, name, amount, due_date, notes, installment_id, created_at, updated_at').eq('user_id', userId).order('created_at'),
    client.from('credits').select('id, name, total_amount, installment_count, first_payment_year, first_payment_month, notes, version, created_at, updated_at').eq('user_id', userId).order('created_at', { ascending: false }),
    client.from('credit_installments').select('id, credit_id, installment_number, year, month, amount, status, paid_at, month_id').eq('user_id', userId).order('installment_number'),
  ])
  return { remoteMonths, remoteDebts, remoteCredits, remoteInstallments, monthsError, debtsError, creditsError, installmentsError }
}

function mapFinanceData(raw: {
  remoteMonths: RawMonth[] | null
  remoteDebts: RawDebt[] | null
  remoteCredits: RawCredit[] | null
  remoteInstallments: RawInstallment[] | null
}): FinanceData {
  return {
    months: (raw.remoteMonths ?? []).map((m) => ({
      id: m.id,
      year: m.year,
      month: m.month,
      salary: Number(m.salary),
      status: m.status,
      salaryConfigured: m.salary_configured !== false,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    })),
    debts: (raw.remoteDebts ?? []).map((d) => ({
      id: d.id,
      monthId: d.month_id,
      name: d.name,
      amount: Number(d.amount),
      dueDate: d.due_date,
      notes: d.notes,
      installmentId: d.installment_id ?? null,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    })),
    credits: (raw.remoteCredits ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      totalAmount: Number(c.total_amount),
      installmentCount: c.installment_count,
      firstPaymentYear: c.first_payment_year,
      firstPaymentMonth: c.first_payment_month,
      notes: c.notes,
      version: c.version,
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    })),
    creditInstallments: (raw.remoteInstallments ?? []).map((i) => ({
      id: i.id,
      creditId: i.credit_id,
      number: i.installment_number,
      year: i.year,
      month: i.month,
      amount: Number(i.amount),
      status: i.status,
      paidAt: i.paid_at,
      monthId: i.month_id ?? null,
    })),
  }
}

async function syncToSupabase(data: FinanceData, userId: string, client: ReturnType<typeof createClient>) {
  const months = data.months.map((m) => ({ id: m.id, user_id: userId, year: m.year, month: m.month, salary: m.salary, status: m.status, created_at: m.createdAt, updated_at: m.updatedAt }))
  const debts = data.debts.map((d) => ({ id: d.id, month_id: d.monthId, user_id: userId, name: d.name, amount: d.amount, due_date: d.dueDate, notes: d.notes, created_at: d.createdAt, updated_at: d.updatedAt }))

  // Upsert primero: un fallo nunca puede dejar la cuenta vacía.
  if (months.length) {
    const { error } = await client.from('months').upsert(months, { onConflict: 'id' })
    if (error) throw error
  }
  if (debts.length) {
    const { error } = await client.from('debts').upsert(debts, { onConflict: 'id' })
    if (error) throw error
  }

  // Elimina únicamente filas que el usuario borró localmente.
  const monthIds = months.map((month) => month.id)
  const debtIds = debts.map((debt) => debt.id)
  const { data: remoteMonths, error: remoteMonthsError } = await client.from('months').select('id').eq('user_id', userId)
  if (remoteMonthsError) throw remoteMonthsError
  const staleMonthIds = (remoteMonths ?? []).map((month: { id: string }) => month.id).filter((id: string) => !monthIds.includes(id))
  if (staleMonthIds.length) {
    const { error } = await client.from('months').delete().eq('user_id', userId).in('id', staleMonthIds)
    if (error) throw error
  }
  const { data: remoteDebts, error: remoteDebtsError } = await client.from('debts').select('id').eq('user_id', userId)
  if (remoteDebtsError) throw remoteDebtsError
  const staleDebtIds = (remoteDebts ?? []).map((debt: { id: string }) => debt.id).filter((id: string) => !debtIds.includes(id))
  if (staleDebtIds.length) {
    const { error } = await client.from('debts').delete().eq('user_id', userId).in('id', staleDebtIds)
    if (error) throw error
  }
}

function buildCreditPayload(id: string, input: CreditInput) {
  return {
    id,
    name: input.name.trim(),
    total_amount: input.totalAmount,
    installment_count: input.installmentCount,
    first_payment_year: input.firstPaymentYear,
    first_payment_month: input.firstPaymentMonth,
    notes: input.notes?.trim() || null,
  }
}

function buildInstallmentsPayload(input: CreditInput) {
  return buildSchedule(
    input.totalAmount,
    input.installmentCount,
    input.firstPaymentYear,
    input.firstPaymentMonth,
  ).map((slot) => ({
    id: createId(),
    number: slot.number,
    year: slot.year,
    month: slot.month,
    amount: slot.amount,
  }))
}

export function FinanceProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = React.useMemo(() => typeof window === 'undefined' ? null : createClient(), [])
  const { user } = useAuth()
  const [data, setData] = React.useState<FinanceData>(EMPTY_DATA)
  const [loaded, setLoaded] = React.useState(false)
  const [loadingError, setLoadingError] = React.useState<string | null>(null)
  const [loadingMessage, setLoadingMessage] = React.useState<string | null>(null)
  const [syncError, setSyncError] = React.useState<string | null>(null)
  const [reloadKey, setReloadKey] = React.useState(0)
  const dataRef = React.useRef(data)
  const lastSyncedData = React.useRef<FinanceData | null>(null)
  const retrySyncAction = React.useRef<(() => Promise<void>) | null>(null)

  React.useEffect(() => {
    dataRef.current = data
  }, [data])

  const applyFinanceData = React.useCallback((nextData: FinanceData) => {
    dataRef.current = nextData
    lastSyncedData.current = nextData
    setData(nextData)
  }, [])

  const reloadFromServer = React.useCallback(async () => {
    if (!user || !supabase) throw new Error('No hay una sesión activa.')
    const result = await loadFinanceQueries(supabase, user.id)
    const error = result.monthsError ?? result.debtsError ?? result.creditsError ?? result.installmentsError
    if (error) throw error
    applyFinanceData(mapFinanceData(result))
    setSyncError(null)
    retrySyncAction.current = null
  }, [applyFinanceData, supabase, user])

  const persistData = React.useCallback(async (nextData: FinanceData) => {
    if (!user || !supabase) throw new Error('No hay una sesión activa.')
    try {
      await syncToSupabase(nextData, user.id, supabase)
      lastSyncedData.current = nextData
      setSyncError(null)
    } catch (error) {
      console.error('[v0] Error guardando finanzas en Supabase', error)
      const message = describeError(
        error,
        'No pudimos guardar los cambios. Revisa tu conexión e inténtalo nuevamente.',
      )
      setSyncError(message)
      throw new Error(message)
    }
  }, [supabase, user])

  const commitData = React.useCallback(async (nextData: FinanceData) => {
    const previousData = dataRef.current
    dataRef.current = nextData
    setData(nextData)
    try {
      await persistData(nextData)
    } catch (error) {
      dataRef.current = previousData
      setData(previousData)
      throw error
    }
  }, [persistData])

  React.useEffect(() => {
    let cancelled = false
    async function loadRemote() {
      if (!user || !supabase) { setData(EMPTY_DATA); setLoaded(true); setLoadingMessage(null); return }
      setLoaded(false)
      setLoadingError(null)
      setLoadingMessage(null)

      let result: Awaited<ReturnType<typeof loadFinanceQueries>> | null = null
      let lastError: unknown = null
      const maxAttempts = 4

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (cancelled) return
        result = await loadFinanceQueries(supabase, user.id)
        lastError = result.monthsError ?? result.debtsError ?? result.creditsError ?? result.installmentsError
        if (!lastError) break
        if (!isJwtTimingError(lastError) || attempt === maxAttempts - 1) break
        setLoadingMessage('Sincronizando sesión...')
        await supabase.auth.refreshSession().catch((error: unknown) => {
          console.error('[v0] No se pudo renovar la sesión antes del reintento', error)
        })
        await wait(1000 * (2 ** attempt))
      }

      if (cancelled || !result) return
      if (lastError) {
        console.error('[v0] Error cargando finanzas desde Supabase', lastError)
        setLoadingMessage(null)
        setLoadingError(isJwtTimingError(lastError)
          ? 'No pudimos validar tu sesión. Por favor vuelve a iniciar sesión.'
          : isNetworkError(lastError)
            ? 'No pudimos conectar con tus finanzas. Revisa tu conexión e inténtalo nuevamente.'
            : 'No pudimos cargar tus finanzas. Inténtalo nuevamente.')
      } else {
        setLoadingError(null)
        setLoadingMessage(null)
        applyFinanceData(mapFinanceData(result))
      }
      setLoaded(true)
    }
    loadRemote()
    return () => { cancelled = true }
  }, [applyFinanceData, reloadKey, supabase, user])

  const value = React.useMemo<FinanceContextValue>(() => {
    const sortedMonths = [...data.months].sort(compareMonthsDesc)
    const activeMonth = selectCalendarMonth(data.months)
    const sortedCredits = [...data.credits].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const getMonth = (monthId: string) =>
      data.months.find((m) => m.id === monthId)

    const getMonthDebts = (monthId: string) =>
      data.debts
        .filter((d) => d.monthId === monthId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))

    const getMonthSummary = (monthId: string): MonthSummary => {
      const month = getMonth(monthId)
      const debts = getMonthDebts(monthId)
      const salary = month?.salary ?? 0
      const totalDebts = debts.reduce((sum, d) => sum + (d.amount || 0), 0)
      return {
        salary,
        totalDebts,
        available: salary - totalDebts,
        debtCount: debts.length,
        salaryConfigured: month?.salaryConfigured !== false,
      }
    }

    const getLatestDebts = (): DebtInput[] => {
      const latest = sortedMonths[0]
      if (!latest) return []
      return getMonthDebts(latest.id)
        .filter((d) => !d.installmentId)
        .map((d) => ({
          name: d.name,
          amount: d.amount,
          dueDate: d.dueDate,
          notes: d.notes,
        }))
    }

    const getCredit = (creditId: string) =>
      data.credits.find((credit) => credit.id === creditId)

    const getCreditInstallments = (creditId: string) =>
      data.creditInstallments
        .filter((installment) => installment.creditId === creditId)
        .sort((a, b) => a.number - b.number)

    const getInstallment = (installmentId: string) =>
      data.creditInstallments.find((installment) => installment.id === installmentId)

    const getCreditSummary = (creditId: string): CreditSummary => {
      const credit = getCredit(creditId)
      const installments = getCreditInstallments(creditId)
      const paid = installments.filter((installment) => installment.status === 'paid')
      const pending = installments.filter((installment) => installment.status !== 'paid')
      const paidAmount = paid.reduce((sum, installment) => sum + installment.amount, 0)
      const pendingAmount = pending.reduce((sum, installment) => sum + installment.amount, 0)
      const installmentCount = credit?.installmentCount ?? installments.length
      const last = installments[installments.length - 1]
      return {
        status: pending.length === 0 && paid.length > 0 ? 'finished' : 'active',
        totalAmount: credit?.totalAmount ?? paidAmount + pendingAmount,
        installmentCount,
        paidCount: paid.length,
        pendingCount: pending.length,
        paidAmount,
        pendingAmount,
        progress: installmentCount > 0 ? Math.round((paid.length / installmentCount) * 100) : 0,
        lastYear: last?.year ?? credit?.firstPaymentYear ?? 0,
        lastMonth: last?.month ?? credit?.firstPaymentMonth ?? 0,
      }
    }

    const getMonthInstallments = (monthId: string) =>
      data.creditInstallments
        .filter((installment) => installment.monthId === monthId)
        .sort((a, b) => a.number - b.number)

    const now = () => new Date().toISOString()

    const createMonth = async (input: NewMonthInput, debts: DebtInput[]): Promise<Month> => {
      const timestamp = now()
      const month: Month = {
        id: createId(),
        month: input.month,
        year: input.year,
        salary: input.salary,
        status: 'active',
        salaryConfigured: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      const newDebts: Debt[] = debts.map((d, index) => ({
        id: createId(),
        monthId: month.id,
        name: d.name,
        amount: d.amount,
        dueDate: d.dueDate,
        notes: d.notes,
        installmentId: null,
        // Se desfasa el timestamp para preservar el orden de ingreso.
        createdAt: new Date(Date.now() + index).toISOString(),
        updatedAt: timestamp,
      }))
      if (!supabase || !user) throw new Error('No hay una sesión activa.')
      const { error } = await supabase.rpc('create_month_with_debts', {
        p_month_id: month.id,
        p_year: month.year,
        p_month: month.month,
        p_salary: month.salary,
        p_debts: newDebts.map((debt) => ({
          id: debt.id,
          name: debt.name,
          amount: debt.amount,
          due_date: debt.dueDate,
          notes: debt.notes,
          created_at: debt.createdAt,
          updated_at: debt.updatedAt,
        })),
      })
      if (error) {
        retrySyncAction.current = async () => { await createMonth(input, debts) }
        setSyncError('No pudimos crear el mes. Revisa tu conexión e inténtalo nuevamente.')
        throw error
      }
      retrySyncAction.current = null
      const localNext: FinanceData = {
        months: [
          ...data.months.map((m) => m.status === 'active' ? { ...m, status: 'finished' as const } : m),
          month,
        ],
        debts: [...data.debts, ...newDebts],
        credits: data.credits,
        creditInstallments: data.creditInstallments,
      }
      // El mes pudo vincular cuotas programadas: se recarga el estado autoritativo.
      try {
        await reloadFromServer()
      } catch (reloadError) {
        console.error('[v0] No se pudo recargar tras crear el mes', reloadError)
        applyFinanceData(localNext)
        setSyncError('El mes se creó, pero no pudimos actualizar la vista. Reintenta la sincronización.')
        retrySyncAction.current = reloadFromServer
      }
      return month
    }

    const updateSalary = async (monthId: string, salary: number) => {
      const nextData = {
        ...data,
        months: data.months.map((m) =>
          m.id === monthId
            ? { ...m, salary, salaryConfigured: salary > 0 ? true : m.salaryConfigured, updatedAt: now() }
            : m,
        ),
      }
      await commitData(nextData)
    }

    const deleteMonth = async (monthId: string) => {
      if (!supabase) throw new Error('No hay una sesión activa.')
      const { error } = await supabase.rpc('delete_month_with_debts', { p_month_id: monthId })
      if (error) {
        retrySyncAction.current = async () => { await deleteMonth(monthId) }
        setSyncError(describeError(error, 'No pudimos eliminar el mes. Revisa tu conexión e inténtalo nuevamente.'))
        throw error
      }
      retrySyncAction.current = null
      const nextData: FinanceData = {
        ...data,
        months: data.months.filter((m) => m.id !== monthId),
        debts: data.debts.filter((d) => d.monthId !== monthId),
      }
      dataRef.current = nextData
      lastSyncedData.current = nextData
      setData(nextData)
      setSyncError(null)
    }

    const addDebt = async (monthId: string, input: DebtInput) => {
      const timestamp = now()
      const debt: Debt = {
        id: createId(),
        monthId,
        name: input.name,
        amount: input.amount,
        dueDate: input.dueDate,
        notes: input.notes,
        installmentId: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      await commitData({ ...data, debts: [...data.debts, debt] })
    }

    const updateDebt = async (debtId: string, input: DebtInput) => {
      const existing = data.debts.find((debt) => debt.id === debtId)
      if (existing?.installmentId) {
        const message = KNOWN_ERROR_MESSAGES.installment_debt_locked
        setSyncError(message)
        throw new Error(message)
      }
      await commitData({ ...data, debts: data.debts.map((d) => d.id === debtId ? { ...d, ...input, updatedAt: now() } : d) })
    }

    const deleteDebt = async (debtId: string) => {
      const existing = data.debts.find((debt) => debt.id === debtId)
      if (existing?.installmentId) {
        const message = KNOWN_ERROR_MESSAGES.installment_debt_locked
        setSyncError(message)
        throw new Error(message)
      }
      await commitData({ ...data, debts: data.debts.filter((d) => d.id !== debtId) })
    }

    const requireClient = () => {
      if (!supabase || !user) throw new Error('No hay una sesión activa.')
      return supabase
    }

    const refreshAfterCredit = async () => {
      try {
        await reloadFromServer()
      } catch (reloadError) {
        console.error('[v0] No se pudo actualizar la vista tras guardar el crédito', reloadError)
        const message = 'Guardamos el crédito, pero no pudimos actualizar la vista. Recarga la página para verlo.'
        setSyncError(message)
        retrySyncAction.current = reloadFromServer
        throw new Error(message)
      }
    }

    const failCreditMutation = (error: unknown, fallback: string) => {
      console.error('[v0] Error en operación de crédito', error)
      const message = describeError(error, fallback)
      setSyncError(message)
      retrySyncAction.current = reloadFromServer
      return new Error(message)
    }

    const createCredit = async (input: CreditInput, options: CreditMutationOptions) => {
      const client = requireClient()
      const creditId = createId()
      const { error } = await client.rpc('create_credit_with_installments', {
        p_credit: buildCreditPayload(creditId, input),
        p_installments: buildInstallmentsPayload(input),
        p_create_missing_months: options.createMissingMonths,
      })
      if (error) {
        throw failCreditMutation(error, 'No pudimos guardar el crédito. Revisa tu conexión e inténtalo nuevamente.')
      }
      await refreshAfterCredit()
    }

    const updateCredit = async (
      creditId: string,
      expectedVersion: number,
      input: CreditInput,
      options: CreditMutationOptions,
    ) => {
      const client = requireClient()
      const { error } = await client.rpc('update_credit_with_installments', {
        p_credit_id: creditId,
        p_expected_version: expectedVersion,
        p_credit: buildCreditPayload(creditId, input),
        p_installments: buildInstallmentsPayload(input),
        p_create_missing_months: options.createMissingMonths,
      })
      if (error) {
        throw failCreditMutation(error, 'No pudimos actualizar el crédito. Revisa tu conexión e inténtalo nuevamente.')
      }
      await refreshAfterCredit()
    }

    const deleteCredit = async (creditId: string, expectedVersion: number) => {
      const client = requireClient()
      const { error } = await client.rpc('delete_credit', {
        p_credit_id: creditId,
        p_expected_version: expectedVersion,
      })
      if (error) {
        throw failCreditMutation(error, 'No pudimos eliminar el crédito. Revisa tu conexión e inténtalo nuevamente.')
      }
      await refreshAfterCredit()
    }

    const setInstallmentPaid = async (installmentId: string, paid: boolean) => {
      const client = requireClient()
      const eventId = createId()
      const { error } = paid
        ? await client.rpc('register_credit_payment', { p_installment_id: installmentId, p_event_id: eventId })
        : await client.rpc('reverse_credit_payment', { p_installment_id: installmentId, p_event_id: eventId })
      if (error) {
        throw failCreditMutation(
          error,
          paid ? 'No pudimos marcar la cuota como pagada.' : 'No pudimos desmarcar la cuota pagada.',
        )
      }
      await refreshAfterCredit()
    }

    return {
      loaded,
      loadingError,
      loadingMessage,
      syncError,
      retryLoad: () => setReloadKey((key) => key + 1),
      retrySync: () => {
        if (retrySyncAction.current) {
          void retrySyncAction.current()
        } else {
          void persistData(data)
        }
      },
      months: data.months,
      activeMonth,
      sortedMonths,
      getMonth,
      getMonthDebts,
      getMonthSummary,
      getLatestDebts,
      createMonth,
      updateSalary,
      deleteMonth,
      addDebt,
      updateDebt,
      deleteDebt,
      sortedCredits,
      getCredit,
      getCreditInstallments,
      getInstallment,
      getCreditSummary,
      getMonthInstallments,
      createCredit,
      updateCredit,
      deleteCredit,
      setInstallmentPaid,
    }
  }, [applyFinanceData, commitData, data, loaded, loadingError, loadingMessage, persistData, reloadFromServer, syncError, supabase, user])

  return (
    <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>
  )
}

export function useFinance(): FinanceContextValue {
  const ctx = React.useContext(FinanceContext)
  if (!ctx) {
    throw new Error('useFinance debe usarse dentro de <FinanceProvider>')
  }
  return ctx
}
