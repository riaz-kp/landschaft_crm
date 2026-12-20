import { addDays, formatCurrency, formatDuration, formatTime } from './format'
import type { AttendanceEntry, DailyWorkReport, Employee, ID, PastOvertimeRule, PersonKind, Settings, WorkHours } from './types'

/**
 * Overtime for the site crew — the execution workers and the foremen. Their
 * day runs between the crew hours in Settings (8 to 5); any time worked before
 * or after it is overtime, paid by the hour on top of their wage or salary.
 * It is worked out from the recorded times, so nobody types it in; the office
 * can still set a figure by hand for a person's day in the attendance register,
 * and that one is used.
 *
 * A change to the hours or the rate counts from the day it is saved. Earlier
 * days keep the rule they had, so overtime already worked never changes.
 */
export interface OvertimeRule {
  /** The rule that applies on a day. */
  on(date: string): DayRule
  /** The employees overtime applies to. Every site worker earns it. */
  foremen: Set<ID>
}

/** The crew's hours and the overtime rate on one day. */
export interface DayRule extends WorkHours {
  ratePerHour: number
}

type RuleSettings = Pick<Settings, 'crewHours' | 'otRatePerHour' | 'otPast'>

const currentRule = ({ crewHours, otRatePerHour }: RuleSettings): DayRule => ({ ...crewHours, ratePerHour: otRatePerHour })

const sameRule = (a: DayRule, b: DayRule) =>
  a.start === b.start && a.end === b.end && a.halfDayEnd === b.halfDayEnd && a.ratePerHour === b.ratePerHour

/**
 * The past rules to store when settings are saved: the rule being replaced
 * ends yesterday. One that itself only started today never covered a past day
 * and is not kept, and changing back the same day leaves no trace.
 */
export function pastRulesAfter(before: RuleSettings, after: RuleSettings, today: string): PastOvertimeRule[] {
  const past = before.otPast ?? []
  const old = currentRule(before)
  const next = currentRule(after)
  if (sameRule(old, next)) return past
  const until = addDays(today, -1)
  const last = past.at(-1)
  const kept = last && last.until >= until ? past : [...past, { ...old, until }]
  const ended = kept.at(-1)
  return ended && sameRule(ended, next) ? kept.slice(0, -1) : kept
}

export function overtimeRule(db: { settings: Settings; employees: Employee[] }): OvertimeRule {
  const now = currentRule(db.settings)
  const past = db.settings.otPast ?? []
  return {
    on: (date) => past.find((p) => date <= p.until) ?? now,
    foremen: new Set(db.employees.filter((e) => e.role === 'foreman').map((e) => e.id)),
  }
}

/** Site workers and foremen. Office staff keep the overtime marked by hand, which is not paid by the hour. */
export function earnsOvertime(kind: PersonKind, personId: ID, rule: OvertimeRule): boolean {
  return kind === 'worker' || rule.foremen.has(personId)
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

type Span = { from?: string; to?: string }

/** Minutes worked outside the crew's day. Spans that overlap, such as two reports for one day, count once. */
export function overtimeMinutes(spans: Span[], rule: Pick<DayRule, 'start' | 'end'>): number {
  const dayStart = toMinutes(rule.start)
  const dayEnd = toMinutes(rule.end)
  const sorted = spans
    .flatMap(({ from, to }) => (from && to ? [[toMinutes(from), toMinutes(to)]] : []))
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0])
  let total = 0
  let counted = 0
  for (const [from, to] of sorted) {
    const start = Math.max(from, counted)
    if (to <= start) continue
    total += Math.max(0, Math.min(to, dayStart) - start) + Math.max(0, to - Math.max(start, dayEnd))
    counted = to
  }
  return total
}

/** The times one person worked on a report: their own where the foreman set them, else the report's. */
export function spanOn(report: DailyWorkReport, personId?: ID): Span {
  const entry = personId ? report.attendance.find((a) => a.workerId === personId) : undefined
  return { from: entry?.checkIn || report.startTime, to: entry?.checkOut || report.endTime }
}

/** Overtime hours on one report: the crew's, from the work timing, or one person's. */
export function reportOvertime(report: DailyWorkReport, rule: OvertimeRule, personId?: ID): number {
  return overtimeMinutes([spanOn(report, personId)], rule.on(report.date)) / 60
}

/** Overtime hours on a register entry: the figure set by hand, else worked out from its times. */
export function entryOvertime(entry: AttendanceEntry, rule: OvertimeRule): number {
  if (entry.status !== 'Present' && entry.status !== 'Half Day') return 0
  return entry.otHours ?? overtimeMinutes([{ from: entry.checkIn, to: entry.checkOut }], rule.on(entry.date)) / 60
}

/** What overtime hours are worth under one rule. Part hours are paid by the minute. */
export function overtimePay(hours: number, rule: Pick<DayRule, 'ratePerHour'>): number {
  return Math.round(hours * rule.ratePerHour)
}

/** 1.5 → "1h 30m". */
export function formatOt(hours: number): string {
  return formatDuration(Math.round(hours * 60))
}

/** Hours to two decimals, for number fields and Excel. */
export function roundOt(hours: number): number {
  return Math.round(hours * 100) / 100
}

/** "₹100 an hour before 08:00 AM and after 05:00 PM", for hints. */
export function overtimeRuleText(rule: Pick<DayRule, 'start' | 'end' | 'ratePerHour'>): string {
  return `${formatCurrency(rule.ratePerHour)} an hour before ${formatTime(rule.start)} and after ${formatTime(rule.end)}`
}

/** "8h × ₹100 an hour"; when the rate changed part way through the days added up, "8h at each day's rate". */
export function overtimeBasis(hours: number, amount: number, rule: Pick<DayRule, 'ratePerHour'>): string {
  return overtimePay(hours, rule) === amount
    ? `${formatOt(hours)} × ${formatCurrency(rule.ratePerHour)} an hour`
    : `${formatOt(hours)} at each day\u2019s rate`
}
