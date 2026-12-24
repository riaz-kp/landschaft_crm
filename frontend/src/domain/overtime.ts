import { addDays, formatCurrency, formatDuration, minutesBetween } from './format'
import type { AttendanceEntry, DailyWorkReport, Employee, ID, PastOvertimeRule, PersonKind, Settings, WorkHours } from './types'

/**
 * Overtime for the site crew — the execution workers and the foremen. A day
 * that runs longer than the crew's day in Settings (8 to 5, so 9 hours), from
 * time in to time out, is overtime past that point, whatever time it started.
 * It is paid by the hour on top of their wage or salary. It is worked out from
 * the recorded times, so nobody types it in; the office can still set a figure
 * by hand for a person's day in the attendance register, and that one is used.
 *
 * A change to the hours or the rate counts from the day it is saved. Earlier
 * days keep the hours and rate they had, so overtime already worked never changes.
 */
export interface OvertimeRule {
  /** The rule that applies on a day. */
  on(date: string): DayRule
  /** The employees overtime applies to. Every site worker earns it. */
  foremen: Set<ID>
  /** The filed reports of a day, to tell which of someone's sites the overtime was worked on. */
  reportsOn(date: string): DailyWorkReport[]
}

/** The crew's hours and the overtime rate on one day. */
export interface DayRule extends WorkHours {
  ratePerHour: number
}

/** The crew's day, whose length is what a day can run to before overtime starts. */
type CrewDay = Pick<DayRule, 'start' | 'end'>

const limitMinutes = (rule: CrewDay) => minutesBetween(rule.start, rule.end)

type RuleSettings = Pick<Settings, 'crewHours' | 'otRatePerHour' | 'otPast'>

export const currentRule = ({ crewHours, otRatePerHour }: RuleSettings): DayRule => ({ ...crewHours, ratePerHour: otRatePerHour })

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

export function overtimeRule(db: { settings: Settings; employees: Employee[]; reports: DailyWorkReport[] }): OvertimeRule {
  const now = currentRule(db.settings)
  const past = db.settings.otPast ?? []
  let byDate: Map<string, DailyWorkReport[]> | undefined
  return {
    on: (date) => past.find((p) => date <= p.until) ?? now,
    foremen: new Set(db.employees.filter((e) => e.role === 'foreman').map((e) => e.id)),
    reportsOn: (date) => {
      if (!byDate) {
        byDate = new Map()
        for (const r of db.reports) {
          if (r.status === 'Draft') continue
          const day = byDate.get(r.date)
          if (day) day.push(r)
          else byDate.set(r.date, [r])
        }
      }
      return byDate.get(date) ?? []
    },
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

/**
 * Minutes of overtime in one person's day. With reports from two sites the day
 * runs from the first start to the last finish, as the register shows it.
 */
export function overtimeMinutes(spans: Span[], rule: CrewDay): number {
  const worked = spans
    .flatMap(({ from, to }) => (from && to ? [[toMinutes(from), toMinutes(to)]] : []))
    .filter(([from, to]) => to > from)
  if (worked.length === 0) return 0
  const length = Math.max(...worked.map(([, to]) => to)) - Math.min(...worked.map(([from]) => from))
  return Math.max(0, length - limitMinutes(rule))
}

/** The times one person worked on a report: their own where the foreman set them, else the report's. */
export function spanOn(report: DailyWorkReport, personId?: ID): Span {
  const entry = personId ? report.attendance.find((a) => a.workerId === personId) : undefined
  return { from: entry?.checkIn || report.startTime, to: entry?.checkOut || report.endTime }
}

/**
 * Overtime hours on one report: the crew's, from the work timing, or one
 * person's. On a day with two sites, the hours at the earlier one count first,
 * so the overtime shows on the report where the day ran over.
 */
export function reportOvertime(report: DailyWorkReport, rule: OvertimeRule, personId?: ID): number {
  const day = rule.on(report.date)
  const own = spanOn(report, personId)
  if (!own.from || !own.to) return 0
  const who = personId ?? report.foremanId
  const startedAt = own.from
  const earlier = rule.reportsOn(report.date)
    .filter((r) => r.id !== report.id
      && (r.foremanId === who || (personId !== undefined && r.attendance.some((a) => a.present && a.workerId === who))))
    .map((r) => ({ id: r.id, ...spanOn(r, personId) }))
    .filter((s) => s.from && s.to && (s.from < startedAt || (s.from === startedAt && s.id < report.id)))
  return (overtimeMinutes([...earlier, own], day) - overtimeMinutes(earlier, day)) / 60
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

/** "₹100 an hour past 9h in a day", for hints. */
export function overtimeRuleText(rule: CrewDay & Pick<DayRule, 'ratePerHour'>): string {
  return `${formatCurrency(rule.ratePerHour)} an hour past ${formatDuration(limitMinutes(rule))} in a day`
}

/** "Time past 9h in a day", to say what counts. */
export function overtimeWhen(rule: CrewDay): string {
  return `Time past ${formatDuration(limitMinutes(rule))} in a day`
}

/** "8h × ₹100 an hour"; when the rate changed part way through the days added up, "8h at each day's rate". */
export function overtimeBasis(hours: number, amount: number, rule: Pick<DayRule, 'ratePerHour'>): string {
  return overtimePay(hours, rule) === amount
    ? `${formatOt(hours)} × ${formatCurrency(rule.ratePerHour)} an hour`
    : `${formatOt(hours)} at each day\u2019s rate`
}
