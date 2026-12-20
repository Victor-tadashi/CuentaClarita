import type { Month } from '@/features/months/types'

export const MIN_INSTALLMENTS = 2
export const MAX_INSTALLMENTS = 36

export interface SchedulePeriod {
  number: number
  year: number
  month: number
  amount: number
}

export function addMonths(year: number, month: number, offset: number) {
  const date = new Date(year, month - 1 + offset, 1)
  return { year: date.getFullYear(), month: date.getMonth() + 1 }
}

/** Reparte el monto en cuotas enteras; las primeras absorben el resto. */
export function installmentAmount(total: number, count: number, index: number) {
  const base = Math.floor(total / count)
  const remainder = total % count
  return base + (index < remainder ? 1 : 0)
}

export function buildSchedule(total: number, count: number, firstYear: number, firstMonth: number): SchedulePeriod[] {
  return Array.from({ length: count }, (_, index) => {
    const period = addMonths(firstYear, firstMonth, index)
    return {
      number: index + 1,
      year: period.year,
      month: period.month,
      amount: installmentAmount(total, count, index),
    }
  })
}

/** Convierte el valor de un input `month` (YYYY-MM) en año y mes. */
export function parseMonthValue(value: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  if (month < 1 || month > 12) return null
  return { year, month }
}

export function formatMonthValue(year: number, month: number) {
  return `${year}-${String(month).padStart(2, '0')}`
}

export function hasMonth(months: Month[], year: number, month: number) {
  return months.some((item) => item.year === year && item.month === month)
}
