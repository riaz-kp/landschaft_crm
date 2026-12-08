import { formatCurrency } from './format'
import type { DailyWorkReport, ID, PersonKind, Settings } from './types'

type TaRule = Pick<Settings, 'taEnabled' | 'taRatePerKm' | 'taFreeKm'>

/** The km of a day's travel that are paid: those past the first `taFreeKm`. */
export function paidKm(km: number, rule: TaRule): number {
  return Math.max(0, km - Math.max(0, rule.taFreeKm || 0))
}

/** TA for one day's travel, or 0 while TA is switched off in Settings. */
export function taAmount(km: number, rule: TaRule): number {
  if (!rule.taEnabled || !rule.taRatePerKm) return 0
  return Math.round(paidKm(km, rule) * rule.taRatePerKm)
}

/** "₹4/km past the first 30 km", for hints and the pay screens. */
export function taRuleText(rule: TaRule): string {
  const rate = `${formatCurrency(rule.taRatePerKm)}/km`
  return rule.taFreeKm > 0 ? `${rate} past the first ${rule.taFreeKm} km a day` : `${rate} from the first km`
}

/** One person's distance on one report: a worker's from the TA table, a foreman's from their own line. */
export function reportKm(report: DailyWorkReport, kind: PersonKind, personId: ID): number {
  if (kind === 'worker') return report.ta.filter((t) => t.workerId === personId).reduce((s, t) => s + (t.distanceKm || 0), 0)
  return report.foremanId === personId ? report.foremanKm ?? 0 : 0
}

export interface TaTotal {
  /** Every km recorded. */
  km: number
  /** The km paid, after each day's free km. */
  paidKm: number
  amount: number
  /** Days with any travel recorded. */
  days: number
}

/**
 * TA a person earned from the daily reports between two dates (inclusive).
 * A day's km are added up across its reports before the free km come off, so
 * two sites in a day count as one trip. Drafts still being filled in on site
 * do not count, as for attendance.
 */
export function taEarned(
  reports: DailyWorkReport[], kind: PersonKind, personId: ID, from: string, to: string, rule: TaRule,
): TaTotal {
  const byDay = new Map<string, number>()
  for (const r of reports) {
    if (r.status === 'Draft' || r.date < from || r.date > to) continue
    const km = reportKm(r, kind, personId)
    if (km > 0) byDay.set(r.date, (byDay.get(r.date) ?? 0) + km)
  }
  let km = 0
  let paid = 0
  let amount = 0
  for (const dayKm of byDay.values()) {
    km += dayKm
    paid += paidKm(dayKm, rule)
    amount += taAmount(dayKm, rule)
  }
  return { km, paidKm: rule.taEnabled ? paid : 0, amount, days: byDay.size }
}
