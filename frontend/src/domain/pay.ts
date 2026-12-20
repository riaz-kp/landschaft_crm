import type { PayRecord } from './types'

export interface PaySummary {
  /** What the days worked so far this month are worth. */
  earned: number
  /** Overtime worked and what it adds, for site workers and foremen. */
  otHours: number
  otEarned: number
  /** TA earned from the km on the daily reports, when TA is on in Settings. */
  taEarned: number
  /** How the TA earned was worked out, when there is any. */
  taBasis?: string
  /** Salary or wages already paid against the month. */
  paid: number
  advances: number
  ta: number
  bonus: number
  deductions: number
  /** Earned (with overtime and TA earned), less what has been paid, advanced or deducted. */
  balance: number
  /** How `earned` was worked out, for the screen. */
  basis: string
}

/**
 * One person's pay for a month. Salaried staff earn their salary pro rata to
 * the days worked against the month's working days; site workers earn their
 * day rate per day. Half days count as half.
 */
export function paySummary(input: {
  records: PayRecord[]
  month: string
  daysWorked: number
  workingDays: number
  monthlySalary?: number
  dailyWage?: number
  /** Overtime worked in the month and its pay, for those who earn it. */
  ot?: { hours: number; amount: number }
  /**
   * TA earned from the daily reports this month. When given (TA is on), it is
   * owed on top of the pay, and TA payments are set against it.
   */
  ta?: { amount: number; km: number; paidKm: number; rule: string }
}): PaySummary {
  const { records, month, daysWorked, workingDays, monthlySalary, dailyWage, ot, ta } = input
  const sum = (types: PayRecord['type'][]) =>
    records.filter((r) => r.period === month && types.includes(r.type)).reduce((s, r) => s + r.amount, 0)

  let earned = 0
  let basis = 'No salary or day rate set'
  if (monthlySalary) {
    earned = workingDays ? Math.round((monthlySalary * daysWorked) / workingDays) : 0
    basis = `${daysWorked} of ${workingDays} working days × ₹${monthlySalary.toLocaleString('en-IN')} a month`
  } else if (dailyWage) {
    earned = Math.round(daysWorked * dailyWage)
    basis = `${daysWorked} days × ₹${dailyWage.toLocaleString('en-IN')} a day`
  }

  const paid = sum(['Salary', 'Wages'])
  const advances = sum(['Advance'])
  const deductions = sum(['Deduction'])
  const taPaid = sum(['TA'])
  // With TA on, what is still owed for travel joins the balance; off, TA payments stand on their own.
  const taOwed = ta ? ta.amount - taPaid : 0
  return {
    earned, otHours: ot?.hours ?? 0, otEarned: ot?.amount ?? 0, taEarned: ta?.amount ?? 0,
    taBasis: ta && ta.km > 0 ? `${ta.paidKm} of ${ta.km} km paid · ${ta.rule}` : undefined,
    paid, advances, ta: taPaid, bonus: sum(['Bonus']), deductions,
    balance: earned + (ot?.amount ?? 0) - paid - advances - deductions + taOwed, basis,
  }
}

export const PAY_TONE: Record<PayRecord['type'], 'green' | 'amber' | 'blue' | 'violet' | 'red' | 'stone'> = {
  Salary: 'green', Wages: 'green', Advance: 'amber', TA: 'blue', Bonus: 'violet', Deduction: 'red',
}
