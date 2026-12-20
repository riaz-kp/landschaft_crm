import { useMemo, useState } from 'react'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import type { DbShape } from '../../data/store'
import { addDays, formatCurrency, formatDate, formatTime, minutesBetween, today } from '../../domain/format'
import { describeRange, type DateRange } from '../../domain/period'
import { titleOf } from '../../domain/roles'
import {
  STATUS_CODE, daysOfMonth, indexRegister, indexWorkerReports, isOffDay, resolveDay, totalsFor,
  type AttendanceTotals, type ResolvedDay,
} from '../../domain/attendance'
import { earnsOvertime, formatOt, overtimePay, overtimeRule, overtimeRuleText, reportOvertime, roundOt } from '../../domain/overtime'
import type { DailyWorkReport, ID, PayRecord, PayType, PersonKind } from '../../domain/types'
import { Checkbox, Modal, Pills, StatTile, Tabs } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { WeekPicker, weekLabel, weekOf } from '../../components/WeekPicker'
import { RUPEES, excelDate, exportWorkbook, sheet } from '../../components/excel'
import { reportKm, taAmount, taEarned } from '../../domain/ta'

type Who = 'all' | PersonKind | 'foreman'
export type PeriodMode = 'week' | 'month' | 'custom'

/** The pay week runs Saturday to Friday. */
export const PAY_WEEK_START = 6
/** Longest custom range: one column a day in the Excel sheet. */
const MAX_DAYS = 92

export interface WeekPerson {
  kind: PersonKind
  id: ID
  name: string
  /** Role for employees, trade for workers. */
  role: string
  group: string
  isForeman: boolean
  monthlySalary?: number
  dailyWage?: number
  days: { date: string; day?: ResolvedDay }[]
  totals: AttendanceTotals
  /** Sites a worker was reported at during the week. */
  sites: string[]
  /** What the days worked are worth: the day rate, or the month's salary spread over its working days. */
  earned: number
  /** Pay for the period's overtime: site workers and foremen only. */
  otEarned: number
  /** TA earned from the km on the week's daily reports (0 while TA is off), and the km behind it. */
  taEarned: number
  taKm: number
  /** Everything paid out in the week, by type. */
  paid: Record<PayType, number>
  /** Salary or wages paid in the period for the month(s) it falls in — set against what the period earned. */
  wagesForWeek: number
  /** Salary or wages paid in the period for an earlier month, such as last month's salary. Listed, not set against the period. */
  paidForEarlier: number
  /** Earned (with overtime and TA earned), less this period's salary or wages paid, advances and deductions — the same rule as the monthly pay summary. */
  net: number
  payments: PayRecord[]
}

const PAY_TYPES: PayType[] = ['Salary', 'Wages', 'Advance', 'TA', 'Bonus', 'Deduction']
const DAY_SHARE: Record<string, number> = { Present: 1, 'Half Day': 0.5 }
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function weekDates(week: DateRange): string[] {
  const count = Math.round((Date.parse(week.to) - Date.parse(week.from)) / 86_400_000) + 1
  return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(week.from, i))
}

/** Every month a range touches, as YYYY-MM. */
function monthsIn(range: DateRange): Set<string> {
  const months = new Set<string>()
  for (let m = range.from.slice(0, 7); m <= range.to.slice(0, 7); m = shiftMonth(m, 1)) months.add(m)
  return months
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const monthRange = (month: string): DateRange => ({ from: `${month}-01`, to: daysOfMonth(month).at(-1)! })
const monthLabel = (month: string) => new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/** What one full day of a person's work is worth: the day rate, or the month's salary over its working days. */
function dayRates(db: DbShape) {
  const holidays = db.settings.holidays
  const workingDaysIn = new Map<string, number>()
  const workingDays = (month: string) => {
    if (!workingDaysIn.has(month)) workingDaysIn.set(month, daysOfMonth(month).filter((d) => !isOffDay(d, holidays)).length)
    return workingDaysIn.get(month)!
  }
  const workers = new Map(db.workers.map((w) => [w.id, w]))
  const employees = new Map(db.employees.map((e) => [e.id, e]))
  return {
    kindOf: (id: ID): PersonKind => (workers.has(id) ? 'worker' : 'employee'),
    rate: (kind: PersonKind, id: ID, date: string, rates?: { dailyWage?: number; monthlySalary?: number }) => {
      const r: { dailyWage?: number; monthlySalary?: number } | undefined = rates
        ?? (kind === 'worker' ? { dailyWage: workers.get(id)?.dailyWage } : { monthlySalary: employees.get(id)?.monthlySalary })
      if (r?.dailyWage) return r.dailyWage
      if (r?.monthlySalary) return r.monthlySalary / (workingDays(date.slice(0, 7)) || 1)
      return 0
    },
  }
}

/** Everyone's days on the register over a period, with what they earned and what was paid out in it. */
export function weeklyAttendanceData(db: DbShape, week: DateRange, who: Who): WeekPerson[] {
  const register = indexRegister(db.attendance)
  const workerReports = indexWorkerReports(db.reports)
  const holidays = db.settings.holidays
  const dates = weekDates(week)
  const { rate } = dayRates(db)
  const siteName = (id: ID) => db.projects.find((p) => p.id === id)?.siteLocation ?? ''
  const weekMonths = monthsIn(week)
  const overtime = overtimeRule(db)

  type Base = Pick<WeekPerson, 'kind' | 'id' | 'name' | 'role' | 'group' | 'isForeman' | 'monthlySalary' | 'dailyWage'>
  const people: Base[] = [
    ...(who === 'worker' ? [] : db.employees
      .filter((e) => e.role !== 'super_admin' && (who !== 'foreman' || e.role === 'foreman'))
      .map((e) => ({
        kind: 'employee' as const, id: e.id, name: e.name, role: titleOf(e), group: e.department,
        isForeman: e.role === 'foreman', monthlySalary: e.monthlySalary,
      }))),
    ...(who === 'employee' || who === 'foreman' ? [] : db.workers.filter((w) => w.active).map((w) => ({
      kind: 'worker' as const, id: w.id, name: w.name, role: w.skill, group: 'Execution Workers', isForeman: false, dailyWage: w.dailyWage,
    }))),
  ]

  return people.map((person) => {
    const days = dates.map((date) => ({
      date, day: date <= today() ? resolveDay(person.kind, person.id, date, register, workerReports, overtime) : undefined,
    }))
    const earned = Math.round(days.reduce((sum, { date, day }) => {
      const share = DAY_SHARE[day?.status ?? ''] ?? 0
      return share ? sum + share * rate(person.kind, person.id, date, person) : sum
    }, 0))
    const payments = db.payRecords
      .filter((r) => r.kind === person.kind && r.personId === person.id && r.date >= week.from && r.date <= week.to)
      .sort((a, b) => a.date.localeCompare(b.date))
    const paid = Object.fromEntries(PAY_TYPES.map((t) => [t, payments.filter((r) => r.type === t).reduce((s, r) => s + r.amount, 0)])) as Record<PayType, number>
    // September's salary paid on 5 October settles September, not the days worked this week.
    const paidForEarlier = payments
      .filter((r) => (r.type === 'Salary' || r.type === 'Wages') && r.period && !weekMonths.has(r.period))
      .reduce((s, r) => s + r.amount, 0)
    const wagesForWeek = paid.Salary + paid.Wages - paidForEarlier
    const ta = taEarned(db.reports, person.kind, person.id, week.from, week.to, db.settings)
    // With TA on, travel still owed joins the net, as on the monthly pay summary.
    const taOwed = db.settings.taEnabled ? ta.amount - paid.TA : 0
    const totals = totalsFor(days, holidays)
    const otEarned = earnsOvertime(person.kind, person.id, overtime) ? overtimePay(totals.ot, overtime) : 0
    return {
      ...person,
      days,
      otEarned,
      taEarned: ta.amount,
      taKm: ta.km,
      totals,
      sites: [...new Set(days.flatMap(({ day }) => day?.projectIds ?? []).map(siteName))].filter(Boolean),
      earned,
      paid,
      wagesForWeek,
      paidForEarlier,
      net: earned + otEarned - wagesForWeek - paid.Advance - paid.Deduction + taOwed,
      payments,
    }
  })
}

/** One filed daily report, with what the day's work on it cost. */
export interface WorkReportRow {
  report: DailyWorkReport
  site: string
  project: string
  foreman: string
  /** People listed present on the report. */
  workers: number
  /** Their wages for the day: a day rate, halved for a half day, split across the sites they were reported at that day. */
  wages: number
  /** The foreman's own day on the report, at their salary or day rate. */
  foremanDay: number
  /** The crew's overtime hours, from the report's work timing or set by hand. */
  ot: number
  /** Overtime pay of everyone on the report, the foreman included, split like the wages when someone was on two sites. */
  otPay: number
  taKm: number
  /** TA on the report's km (0 while TA is off), each day's free km shared across that day's reports. */
  ta: number
  total: number
}

/** The period's submitted daily reports, oldest first, each priced from the register and the pay rates. */
export function workReportRows(db: DbShape, range: DateRange): WorkReportRow[] {
  const register = indexRegister(db.attendance)
  const workerReports = indexWorkerReports(db.reports)
  const { kindOf, rate } = dayRates(db)
  const overtime = overtimeRule(db)
  const filed = db.reports.filter((r) => r.status !== 'Draft' && r.date >= range.from && r.date <= range.to)
  const sameDay = new Map<string, DailyWorkReport[]>()
  for (const r of db.reports) if (r.status !== 'Draft') sameDay.set(r.date, [...(sameDay.get(r.date) ?? []), r])

  /** A person's day on one report: their share of a day worked and its overtime, split across the reports they are on that day. */
  const dayCost = (id: ID, date: string) => {
    const kind = kindOf(id)
    const day = resolveDay(kind, id, date, register, workerReports, overtime)
    const share = DAY_SHARE[day?.status ?? ''] ?? 0
    const on = workerReports.get(id)?.get(date)?.length || 1
    return {
      wage: (share / on) * rate(kind, id, date),
      ot: earnsOvertime(kind, id, overtime) ? ((day?.otHours ?? 0) / on) * overtime.ratePerHour : 0,
    }
  }
  /** A person's TA on one report: the day's TA, shared by the km on each of that day's reports. */
  const taCost = (report: DailyWorkReport, id: ID) => {
    const kind = kindOf(id)
    const km = reportKm(report, kind, id)
    if (!km) return 0
    const dayKm = (sameDay.get(report.date) ?? []).reduce((s, r) => s + reportKm(r, kind, id), 0)
    return taAmount(dayKm, db.settings) * (km / (dayKm || km))
  }

  return filed
    .map((report) => {
      const project = db.projects.find((p) => p.id === report.projectId)
      const present = [...new Set(report.attendance.filter((a) => a.present).map((a) => a.workerId))].filter((id) => id !== report.foremanId)
      const crew = present.map((id) => dayCost(id, report.date))
      const foremanCost = dayCost(report.foremanId, report.date)
      const wages = Math.round(crew.reduce((s, c) => s + c.wage, 0))
      const foremanDay = Math.round(foremanCost.wage)
      const otPay = Math.round(crew.reduce((s, c) => s + c.ot, foremanCost.ot))
      const travellers = [...new Set([report.foremanId, ...report.ta.map((t) => t.workerId)])]
      const ta = Math.round(travellers.reduce((s, id) => s + taCost(report, id), 0))
      const taKm = report.ta.reduce((s, t) => s + (t.distanceKm || 0), 0) + (report.foremanKm ?? 0)
      return {
        report,
        site: report.siteLocation || project?.siteLocation || '',
        project: project?.name ?? '',
        foreman: db.employees.find((e) => e.id === report.foremanId)?.name ?? '',
        workers: present.length,
        ot: reportOvertime(report, overtime), otPay,
        wages, foremanDay, taKm, ta,
        total: wages + foremanDay + otPay + ta,
      }
    })
    .sort((a, b) => a.report.date.localeCompare(b.report.date) || a.site.localeCompare(b.site))
}

const rateBasis = (p: WeekPerson) =>
  p.dailyWage ? `${formatCurrency(p.dailyWage)} a day` : p.monthlySalary ? `${formatCurrency(p.monthlySalary)} a month` : 'No rate set'
const hours = (t: AttendanceTotals) => Math.round(t.minutes / 6) / 10
/** −₹3,300 rather than ₹-3,300: a negative balance means more was paid than the week earned. */
const signed = (n: number, compact = false) => (n < 0 ? `−${formatCurrency(-n, compact)}` : formatCurrency(n, compact))

async function exportWeeklyAttendance(db: DbShape, people: WeekPerson[], work: WorkReportRow[], week: DateRange, periodLabel: string, whoLabel: string, withPay: boolean) {
  const holidays = db.settings.holidays
  const dates = weekDates(week)
  const kindLabel = (p: WeekPerson) => (p.kind === 'worker' ? 'Worker' : 'Employee')
  const sum = (f: (p: WeekPerson) => number) => people.reduce((s, p) => s + f(p), 0)
  const dayCode = (date: string, day?: ResolvedDay) =>
    day ? STATUS_CODE[day.status] : date > today() ? '' : isOffDay(date, holidays) ? 'Off' : '·'
  const personName = (id: ID) => db.employees.find((e) => e.id === id)?.name ?? ''
  const dayRows = people.flatMap((p) => p.days.filter((d) => d.day).map((d) => ({ person: p, date: d.date, day: d.day! })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.person.name.localeCompare(b.person.name))

  // Counts and rupee amounts sit in separate columns so half days keep their decimals.
  type SummaryRow = { label: string; value?: string | number | Date; amount?: number }
  const summary: SummaryRow[] = [
    { label: 'Report', value: `Landschaft CRM — attendance${withPay ? ' and payout' : ''}` },
    { label: 'Period', value: periodLabel }, { label: 'People', value: `${people.length} · ${whoLabel}` },
    { label: 'Generated', value: excelDate(today()) },
    { label: 'Working days in the period', value: dates.filter((d) => !isOffDay(d, holidays)).length },
    { label: 'Days worked (half days as ½)', value: sum((p) => p.totals.days) },
    { label: 'Present', value: sum((p) => p.totals.present) }, { label: 'Half days', value: sum((p) => p.totals.half) },
    { label: 'Leave', value: sum((p) => p.totals.leave) }, { label: 'Absent', value: sum((p) => p.totals.absent) },
    { label: 'Overtime hours', value: roundOt(sum((p) => p.totals.ot)) },
    { label: 'Daily work reports filed', value: work.length },
    ...(withPay ? [
      { label: 'Work reports: workers\u2019 wages', amount: work.reduce((s, r) => s + r.wages, 0) },
      { label: 'Work reports: foremen\u2019s days', amount: work.reduce((s, r) => s + r.foremanDay, 0) },
      { label: 'Work reports: overtime', amount: work.reduce((s, r) => s + r.otPay, 0) },
      ...(db.settings.taEnabled ? [{ label: 'Work reports: TA', amount: work.reduce((s, r) => s + r.ta, 0) }] : []),
      { label: 'Work reports: total', amount: work.reduce((s, r) => s + r.total, 0) },
      { label: 'Earned in the period', amount: sum((p) => p.earned) },
      { label: `Overtime earned in the period (${formatCurrency(db.settings.otRatePerHour)} an hour)`, amount: sum((p) => p.otEarned) },
      ...(db.settings.taEnabled ? [{ label: 'TA earned in the period (from the daily reports)', amount: sum((p) => p.taEarned) }] : []),
      { label: 'Salary and wages paid for this period', amount: sum((p) => p.wagesForWeek) },
      { label: 'Advances', amount: sum((p) => p.paid.Advance) }, { label: 'Deductions', amount: sum((p) => p.paid.Deduction) },
      { label: 'TA paid', amount: sum((p) => p.paid.TA) }, { label: 'Bonus paid', amount: sum((p) => p.paid.Bonus) },
      { label: 'Net payable', amount: sum((p) => p.net) },
      { label: 'Salary and wages paid for earlier months (not set against this period)', amount: sum((p) => p.paidForEarlier) },
    ] : []),
  ]

  // A last row with the sums, so the sheet reads like the paper register.
  type WorkTotals = Omit<WorkReportRow, 'report' | 'site' | 'project' | 'foreman'>
  type WorkSheetRow = { row?: WorkReportRow; totals?: WorkTotals }
  const workTotals: WorkTotals = {
    workers: work.reduce((s, r) => s + r.workers, 0), wages: work.reduce((s, r) => s + r.wages, 0),
    foremanDay: work.reduce((s, r) => s + r.foremanDay, 0), taKm: work.reduce((s, r) => s + r.taKm, 0),
    ot: work.reduce((s, r) => s + r.ot, 0), otPay: work.reduce((s, r) => s + r.otPay, 0),
    ta: work.reduce((s, r) => s + r.ta, 0), total: work.reduce((s, r) => s + r.total, 0),
  }
  const workRows: WorkSheetRow[] = [...work.map((row) => ({ row })), ...(work.length ? [{ totals: workTotals }] : [])]
  const wr = (k: keyof WorkTotals) => (r: WorkSheetRow) => (r.row ? r.row[k] : r.totals![k])

  await exportWorkbook(`Attendance${withPay ? ' and payout' : ''} ${week.from} to ${week.to}`, [
    sheet({
      name: 'Summary',
      rows: summary,
      columns: [
        { header: 'Measure', value: (r) => r.label, width: 30 },
        { header: 'Value', value: (r) => r.value, width: 44 },
        ...(withPay ? [{ header: 'Amount (₹)', value: (r: SummaryRow) => r.amount, width: 16, format: RUPEES }] : []),
      ],
    }),
    sheet({
      name: 'Attendance',
      rows: people,
      columns: [
        { header: 'Name', value: (p) => p.name, width: 18 },
        { header: 'Type', value: kindLabel, width: 10 },
        { header: 'Department / Trade', value: (p) => (p.kind === 'worker' ? p.role : p.group), width: 20 },
        ...dates.map((date, i) => ({
          header: `${WEEKDAY[new Date(date + 'T00:00:00').getDay()]} ${date.slice(8)}/${date.slice(5, 7)}`,
          value: (p: WeekPerson) => dayCode(date, p.days[i].day),
          width: 9,
        })),
        { header: 'Present', value: (p) => p.totals.present, width: 9 },
        { header: 'Half days', value: (p) => p.totals.half, width: 10 },
        { header: 'Leave', value: (p) => p.totals.leave, width: 8 },
        { header: 'Absent', value: (p) => p.totals.absent, width: 8 },
        { header: 'Days worked', value: (p) => p.totals.days, width: 12 },
        { header: 'Hours', value: (p) => hours(p.totals), width: 8 },
        { header: 'OT hours', value: (p) => p.totals.ot, width: 9 },
        { header: 'Sites', value: (p) => p.sites.join(', '), width: 34 },
      ],
    }),
    sheet({
      name: 'Daily Detail',
      rows: dayRows,
      columns: [
        { header: 'Date', value: (r) => excelDate(r.date), width: 12 },
        { header: 'Day', value: (r) => WEEKDAY[new Date(r.date + 'T00:00:00').getDay()], width: 6 },
        { header: 'Name', value: (r) => r.person.name, width: 18 },
        { header: 'Type', value: (r) => kindLabel(r.person), width: 10 },
        { header: 'Status', value: (r) => r.day.status, width: 10 },
        { header: 'In', value: (r) => (r.day.checkIn ? formatTime(r.day.checkIn) : ''), width: 10 },
        { header: 'Out', value: (r) => (r.day.checkOut ? formatTime(r.day.checkOut) : ''), width: 10 },
        { header: 'Hours', value: (r) => (r.day.checkIn && r.day.checkOut ? Math.round(minutesBetween(r.day.checkIn, r.day.checkOut) / 6) / 10 : undefined), width: 8 },
        { header: 'OT hours', value: (r) => (r.day.otHours ? roundOt(r.day.otHours) : undefined), width: 9 },
        { header: 'Off day', value: (r) => isOffDay(r.date, holidays), width: 9 },
        { header: 'From', value: (r) => (r.day.source === 'report' ? 'Daily report' : 'Register'), width: 13 },
        { header: 'Project', value: (r) => r.day.projectIds.map((id) => db.projects.find((p) => p.id === id)?.name).filter(Boolean).join(', '), width: 30 },
      ],
    }),
    sheet({
      name: 'Work Reports',
      rows: workRows,
      columns: [
        { header: 'Date', value: (r) => (r.row ? excelDate(r.row.report.date) : 'Total'), width: 12 },
        { header: 'Day', value: (r) => (r.row ? WEEKDAY[new Date(r.row.report.date + 'T00:00:00').getDay()] : ''), width: 6 },
        { header: 'Site', value: (r) => r.row?.site ?? '', width: 22 },
        { header: 'Project', value: (r) => r.row?.project ?? '', width: 28 },
        { header: 'Foreman', value: (r) => r.row?.foreman ?? '', width: 14 },
        { header: 'Workers present', value: wr('workers'), width: 15 },
        { header: 'Hours', value: (r) => (r.row ? `${r.row.report.startTime || ''}–${r.row.report.endTime || ''}` : ''), width: 13 },
        { header: 'OT hours', value: (r) => roundOt(wr('ot')(r)) || undefined, width: 9 },
        ...(withPay ? [
          { header: 'Workers\u2019 wages (\u20b9)', value: wr('wages'), width: 16, format: RUPEES },
          { header: 'Foreman\u2019s day (\u20b9)', value: wr('foremanDay'), width: 16, format: RUPEES },
          { header: 'OT pay (\u20b9)', value: wr('otPay'), width: 12, format: RUPEES },
          ...(db.settings.taEnabled ? [
            { header: 'TA km', value: wr('taKm'), width: 8 },
            { header: 'TA (\u20b9)', value: wr('ta'), width: 10, format: RUPEES },
          ] : []),
          { header: 'Total (\u20b9)', value: wr('total'), width: 13, format: RUPEES },
        ] : []),
        { header: 'Status', value: (r) => r.row?.report.status ?? '', width: 11 },
        { header: 'Work done', value: (r) => r.row?.report.workDone.filter(Boolean).join('; ') ?? '', width: 50 },
      ],
    }),
    ...(withPay ? [
      sheet({
        name: 'Payout',
        rows: people,
        columns: [
          { header: 'Name', value: (p) => p.name, width: 18 },
          { header: 'Type', value: kindLabel, width: 10 },
          { header: 'Role / Trade', value: (p) => p.role, width: 24 },
          { header: 'Rate', value: rateBasis, width: 18 },
          { header: 'Days worked', value: (p) => p.totals.days, width: 12 },
          { header: 'OT hours', value: (p) => p.totals.ot, width: 9 },
          { header: 'Earned (₹)', value: (p) => p.earned, width: 12, format: RUPEES },
          { header: 'OT pay (₹)', value: (p) => p.otEarned, width: 12, format: RUPEES },
          ...(db.settings.taEnabled ? [
            { header: 'TA km', value: (p: WeekPerson) => p.taKm || undefined, width: 8 },
            { header: 'TA earned (₹)', value: (p: WeekPerson) => p.taEarned, width: 13, format: RUPEES },
          ] : []),
          { header: 'Salary / wages paid (₹)', value: (p) => p.wagesForWeek, width: 20, format: RUPEES },
          { header: 'Advances (₹)', value: (p) => p.paid.Advance, width: 13, format: RUPEES },
          { header: 'Deductions (₹)', value: (p) => p.paid.Deduction, width: 14, format: RUPEES },
          { header: 'Net payable (₹)', value: (p) => p.net, width: 15, format: RUPEES },
          { header: 'Paid for earlier months (₹)', value: (p) => p.paidForEarlier, width: 24, format: RUPEES },
          { header: 'TA paid (₹)', value: (p) => p.paid.TA, width: 12, format: RUPEES },
          { header: 'Bonus paid (₹)', value: (p) => p.paid.Bonus, width: 13, format: RUPEES },
          { header: 'Total paid out (₹)', value: (p) => PAY_TYPES.filter((t) => t !== 'Deduction').reduce((s, t) => s + p.paid[t], 0), width: 17, format: RUPEES },
        ],
      }),
      sheet({
        name: 'Payments',
        rows: people.flatMap((p) => p.payments.map((r) => ({ person: p, record: r }))).sort((a, b) => a.record.date.localeCompare(b.record.date)),
        columns: [
          { header: 'Date', value: (r) => excelDate(r.record.date), width: 12 },
          { header: 'Name', value: (r) => r.person.name, width: 18 },
          { header: 'Type', value: (r) => kindLabel(r.person), width: 10 },
          { header: 'Payment', value: (r) => r.record.type, width: 11 },
          { header: 'Amount (₹)', value: (r) => r.record.amount, width: 12, format: RUPEES },
          { header: 'Method', value: (r) => r.record.method, width: 14 },
          { header: 'For month', value: (r) => r.record.period ?? '', width: 10 },
          { header: 'Note', value: (r) => r.record.note ?? '', width: 34 },
          { header: 'Paid by', value: (r) => personName(r.record.paidBy), width: 14 },
        ],
      }),
    ] : []),
  ])
}

/** Weekly (Saturday to Friday), a calendar month, or any range of dates. */
export function PeriodPicker({ mode, onMode, range, onChange }: {
  mode: PeriodMode; onMode: (m: PeriodMode) => void; range: DateRange; onChange: (r: DateRange) => void
}) {
  const month = range.from.slice(0, 7)
  return (
    <div className="space-y-3">
      <Pills<PeriodMode>
        active={mode}
        onChange={(m) => {
          onMode(m)
          if (m === 'week') onChange(weekOf(today(), PAY_WEEK_START))
          if (m === 'month') onChange(monthRange(today().slice(0, 7)))
        }}
        options={[
          { key: 'week', label: 'Weekly' },
          { key: 'month', label: 'Monthly' },
          { key: 'custom', label: 'Custom' },
        ]}
      />
      {mode === 'week' && <WeekPicker week={range} onChange={onChange} weekStart={PAY_WEEK_START} />}
      {mode === 'month' && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-stone-200 bg-white p-1">
            <button type="button" onClick={() => onChange(monthRange(shiftMonth(month, -1)))} className="btn-icon h-8 w-8" aria-label="Previous month">
              <Icon name="chevron" className="h-4 w-4 rotate-180" />
            </button>
            <span className="min-w-[150px] px-1 text-center text-sm font-semibold tabular-nums text-stone-900">{monthLabel(month)}</span>
            <button type="button" onClick={() => onChange(monthRange(shiftMonth(month, 1)))} className="btn-icon h-8 w-8" aria-label="Next month">
              <Icon name="chevron" className="h-4 w-4" />
            </button>
          </div>
          <input
            type="month" className="input w-auto py-1.5" value={month} aria-label="Month"
            onChange={(e) => e.target.value && onChange(monthRange(e.target.value))}
          />
        </div>
      )}
      {mode === 'custom' && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date" className="input w-auto py-1.5" value={range.from} max={range.to} aria-label="From"
            onChange={(e) => e.target.value && onChange({ from: e.target.value, to: e.target.value > range.to ? e.target.value : range.to })}
          />
          <span className="text-sm text-stone-400">to</span>
          <input
            type="date" className="input w-auto py-1.5" value={range.to} min={range.from} aria-label="To"
            onChange={(e) => e.target.value && onChange({ from: e.target.value < range.from ? e.target.value : range.from, to: e.target.value })}
          />
        </div>
      )}
    </div>
  )
}

type View = 'people' | 'work'

/** Picks a period and who to include, previews the totals and the daily work reports, and downloads the workbook. */
export function WeeklyAttendanceReportModal({ onClose, initialWho = 'all' }: { onClose: () => void; initialWho?: Who }) {
  const db = useDb()
  const { can } = usePermissions()
  const canSeePay = can('Accounts', 'view') || can('Employees', 'edit')
  const [mode, setMode] = useState<PeriodMode>('week')
  const [range, setRange] = useState(() => weekOf(today(), PAY_WEEK_START))
  const [who, setWho] = useState<Who>(initialWho)
  const [view, setView] = useState<View>('people')
  const [withPay, setWithPay] = useState(canSeePay)
  const [exporting, setExporting] = useState(false)
  const days = weekDates(range).length
  const tooLong = days > MAX_DAYS
  const people = useMemo(() => (tooLong ? [] : weeklyAttendanceData(db, range, who)), [db, range, who, tooLong])
  const work = useMemo(() => (tooLong ? [] : workReportRows(db, range)), [db, range, tooLong])
  const pay = withPay && canSeePay
  const ta = db.settings.taEnabled
  const whoLabel = {
    all: 'employees and execution workers', employee: 'employees', foreman: 'foremen', worker: 'execution workers',
  }[who]
  const periodLabel = mode === 'week' ? `Week ${weekLabel(range)} (Sat–Fri)` : mode === 'month' ? monthLabel(range.from.slice(0, 7)) : describeRange(range)
  const sum = (f: (p: WeekPerson) => number) => people.reduce((s, p) => s + f(p), 0)
  const workSum = (f: (r: WorkReportRow) => number) => work.reduce((s, r) => s + f(r), 0)
  const foremen = db.employees.filter((e) => e.role === 'foreman').length

  const download = async () => {
    setExporting(true)
    try {
      await exportWeeklyAttendance(db, people, work, range, periodLabel, whoLabel, pay)
      onClose()
    } finally {
      setExporting(false)
    }
  }

  const th = 'px-2 py-2 text-right'
  const td = 'px-2 py-1.5 text-right tabular-nums'

  return (
    <Modal
      title={canSeePay ? 'Attendance & payout report' : 'Attendance report'}
      size="xl"
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Cancel</button>
        <button onClick={download} disabled={exporting || tooLong} className="btn-primary">
          <Icon name="upload" className="h-4 w-4 rotate-180" /> {exporting ? 'Preparing…' : 'Download Excel'}
        </button>
      </>}
    >
      <div className="space-y-4">
        <PeriodPicker mode={mode} onMode={setMode} range={range} onChange={setRange} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Pills<Who>
            active={who}
            onChange={setWho}
            options={[
              { key: 'all', label: 'Everyone' },
              { key: 'employee', label: 'Employees' },
              ...(foremen ? [{ key: 'foreman' as const, label: 'Foremen' }] : []),
              { key: 'worker', label: 'Execution Workers' },
            ]}
          />
          {canSeePay && <Checkbox checked={withPay} onChange={setWithPay} label="Show amounts & payout" />}
        </div>

        {tooLong ? (
          <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
            Pick {MAX_DAYS} days or fewer — this range is {days} days. For longer, download one month at a time.
          </p>
        ) : <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatTile label="Days Worked" value={sum((p) => p.totals.days)} sub={`${people.length} people · ${formatOt(sum((p) => p.totals.ot))} OT`} icon="calendar" />
            {pay ? <>
              <StatTile label="Earned" value={formatCurrency(sum((p) => p.earned), true)} tone="green" icon="rupee" sub={describeRange(range)} />
              <StatTile label="Work Reports" value={formatCurrency(workSum((r) => r.total), true)} tone="blue" icon="hardhat" sub={`${work.length} reports`} />
              <StatTile label="Net Payable" value={signed(sum((p) => p.net), true)} tone="amber" icon="wallet" sub="after pay and advances" />
            </> : <>
              <StatTile label="Absent" value={sum((p) => p.totals.absent)} tone="red" icon="alert" />
              <StatTile label="Leave" value={sum((p) => p.totals.leave)} tone="blue" icon="calendar" />
              <StatTile label="Work Reports" value={work.length} tone="green" icon="hardhat" sub={`${workSum((r) => r.workers)} worker-days`} />
            </>}
          </div>

          <Tabs<View>
            active={view}
            onChange={setView}
            tabs={[
              { key: 'people', label: 'People', count: people.length },
              { key: 'work', label: 'Work reports', count: work.length },
            ]}
          />

          {view === 'people' ? (
            <div className="max-h-80 overflow-auto rounded-xl border border-stone-200">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  <tr>
                    <th className="px-3 py-2">Name</th>
                    <th className={th}>Days</th>
                    <th className={th}>Leave</th>
                    <th className={th}>Absent</th>
                    <th className={th}>OT</th>
                    {pay && <>
                      <th className={th}>Rate</th>
                      <th className={th}>Earned</th>
                      <th className={th}>OT pay</th>
                      {ta && <th className={th}>TA</th>}
                      <th className={th}>Paid</th>
                      <th className="px-3 py-2 text-right">Net payable</th>
                    </>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {people.map((p) => (
                    <tr key={`${p.kind}-${p.id}`}>
                      <td className="px-3 py-1.5">
                        <span className="font-medium text-stone-800">{p.name}</span>
                        <span className="ml-1.5 text-xs text-stone-400">{p.kind === 'worker' ? p.role : p.isForeman ? `${p.role}` : p.group}</span>
                      </td>
                      <td className={td}>{p.totals.days}</td>
                      <td className={`${td} text-stone-500`}>{p.totals.leave || '—'}</td>
                      <td className={`${td} text-stone-500`}>{p.totals.absent || '—'}</td>
                      <td className={`${td} text-stone-500`}>{p.totals.ot ? formatOt(p.totals.ot) : '—'}</td>
                      {pay && <>
                        <td className={`${td} text-xs text-stone-400`}>{p.dailyWage ? `${formatCurrency(p.dailyWage)}/day` : p.monthlySalary ? `${formatCurrency(p.monthlySalary, true)}/mo` : '—'}</td>
                        <td className={td}>{p.earned ? formatCurrency(p.earned) : '—'}</td>
                        <td className={td}>{p.otEarned ? formatCurrency(p.otEarned) : '—'}</td>
                        {ta && <td className={td}>{p.taEarned ? formatCurrency(p.taEarned) : '—'}</td>}
                        <td className={td}>{p.wagesForWeek + p.paid.Advance ? formatCurrency(p.wagesForWeek + p.paid.Advance) : '—'}</td>
                        <td className={`px-3 py-1.5 text-right font-semibold tabular-nums ${p.net < 0 ? 'text-red-700' : 'text-stone-900'}`}>{signed(p.net)}</td>
                      </>}
                    </tr>
                  ))}
                </tbody>
                {people.length > 0 && (
                  <tfoot className="sticky bottom-0 border-t-2 border-stone-200 bg-stone-50 font-semibold text-stone-900">
                    <tr>
                      <td className="px-3 py-2">Total · {people.length}</td>
                      <td className={td}>{sum((p) => p.totals.days)}</td>
                      <td className={td}>{sum((p) => p.totals.leave)}</td>
                      <td className={td}>{sum((p) => p.totals.absent)}</td>
                      <td className={td}>{formatOt(sum((p) => p.totals.ot))}</td>
                      {pay && <>
                        <td />
                        <td className={td}>{formatCurrency(sum((p) => p.earned))}</td>
                        <td className={td}>{formatCurrency(sum((p) => p.otEarned))}</td>
                        {ta && <td className={td}>{formatCurrency(sum((p) => p.taEarned))}</td>}
                        <td className={td}>{formatCurrency(sum((p) => p.wagesForWeek + p.paid.Advance))}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{signed(sum((p) => p.net))}</td>
                      </>}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          ) : (
            <div className="max-h-80 overflow-auto rounded-xl border border-stone-200">
              {work.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-stone-500">No daily work reports filed in this period.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-stone-50 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-2 py-2">Site · Foreman</th>
                      <th className={th}>Workers</th>
                      <th className={th}>OT</th>
                      {pay && <>
                        <th className={th}>Wages</th>
                        <th className={th}>Foreman</th>
                        <th className={th}>OT pay</th>
                        {ta && <th className={th}>TA</th>}
                        <th className="px-3 py-2 text-right">Amount</th>
                      </>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {work.map((r) => (
                      <tr key={r.report.id}>
                        <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-stone-600">
                          {WEEKDAY[new Date(r.report.date + 'T00:00:00').getDay()]} {formatDate(r.report.date)}
                        </td>
                        <td className="px-2 py-1.5">
                          <span className="font-medium text-stone-800">{r.site || r.project}</span>
                          <span className="ml-1.5 text-xs text-stone-400">{r.foreman}</span>
                        </td>
                        <td className={td}>{r.workers}</td>
                        <td className={`${td} text-stone-500`}>{r.ot ? formatOt(r.ot) : '—'}</td>
                        {pay && <>
                          <td className={td}>{formatCurrency(r.wages)}</td>
                          <td className={td}>{r.foremanDay ? formatCurrency(r.foremanDay) : '—'}</td>
                          <td className={td}>{r.otPay ? formatCurrency(r.otPay) : '—'}</td>
                          {ta && <td className={td}>{r.ta ? formatCurrency(r.ta) : '—'}</td>}
                          <td className="px-3 py-1.5 text-right font-semibold tabular-nums text-stone-900">{formatCurrency(r.total)}</td>
                        </>}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="sticky bottom-0 border-t-2 border-stone-200 bg-stone-50 font-semibold text-stone-900">
                    <tr>
                      <td className="px-3 py-2" colSpan={2}>Total · {work.length} reports</td>
                      <td className={td}>{workSum((r) => r.workers)}</td>
                      <td className={td}>{formatOt(workSum((r) => r.ot))}</td>
                      {pay && <>
                        <td className={td}>{formatCurrency(workSum((r) => r.wages))}</td>
                        <td className={td}>{formatCurrency(workSum((r) => r.foremanDay))}</td>
                        <td className={td}>{formatCurrency(workSum((r) => r.otPay))}</td>
                        {ta && <td className={td}>{formatCurrency(workSum((r) => r.ta))}</td>}
                        <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(workSum((r) => r.total))}</td>
                      </>}
                    </tr>
                  </tfoot>
                </table>
              )}
            </div>
          )}

          <p className="text-xs text-stone-500">
            Weeks run Saturday to Friday. Sheets: Summary, Attendance (P / H / L / A for each day), Daily Detail (times, overtime, site), Work Reports (each filed daily report{pay && ' with its amount and a total row'})
            {pay && ', Payout and Payments'}. Workers' and foremen's days come from the register, or from the daily reports where the register is blank — a foreman who filed a report counts as present that day.
            {pay && ' A work report’s amount is the day’s wages of the workers on it (halved for a half day, split when someone was on two sites), the foreman’s day at their salary or day rate, plus everyone’s overtime'}
            {pay && ta && ', and the TA on its km'}
            {pay && '. Earned is the day rate per day worked, or the monthly salary spread over the month’s working days. Net payable is earned less the salary or wages, advances and deductions paid in the period; pay for an earlier month, such as last month’s salary, is listed separately and not set against it.'}
            {pay && ` Overtime is paid to execution workers and foremen at ${overtimeRuleText({ ...db.settings.crewHours, ratePerHour: db.settings.otRatePerHour })}, and added to net payable.`}
            {pay && ta && ' TA earned from the km on the daily reports is added to net payable, less TA paid in the period.'}
          </p>
        </>}
      </div>
    </Modal>
  )
}
