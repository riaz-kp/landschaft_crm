import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { formatCurrency, formatDate, formatDuration, minutesBetween, today } from '../../domain/format'
import { formatOt, overtimeRule, reportOvertime } from '../../domain/overtime'
import { describeRange } from '../../domain/period'
import {
  PageHeader, Section, StatusBadge, SiteName, Table, EmptyState, StatTile,
} from '../../components/ui'
import { weekOf } from '../../components/WeekPicker'
import { PAY_WEEK_START, PeriodPicker, workReportRows, type PeriodMode } from './WeeklyAttendanceReport'

/**
 * Work history, grouped by foreman rather than by site, for a week (Saturday
 * to Friday), a month or any dates. Those who see pay also see what each
 * report's day of work cost, with a total per foreman and for the period.
 */
export function WorkReports() {
  const db = useDb()
  const { can } = usePermissions()
  const canSeePay = can('Accounts', 'view') || can('Employees', 'edit')
  const [mode, setMode] = useState<PeriodMode>('week')
  const [range, setRange] = useState(() => weekOf(today(), PAY_WEEK_START))
  const foremen = db.employees.filter((e) => e.role === 'foreman')
  const ta = db.settings.taEnabled
  const overtime = overtimeRule(db)

  const inRange = db.reports.filter((r) => r.date >= range.from && r.date <= range.to)
  // Drafts are listed but not priced: they only count once submitted, as for attendance.
  const priced = useMemo(() => new Map(workReportRows(db, range).map((row) => [row.report.id, row])), [db, range])
  const filed = inRange.filter((r) => r.status !== 'Draft')
  const total = [...priced.values()].reduce((s, r) => s + r.total, 0)
  const present = (r: (typeof inRange)[number]) => r.attendance.filter((a) => a.present).length

  return (
    <div>
      <PageHeader
        title="Work Reports"
        subtitle={`Every daily report filed, grouped by the foreman who filed it${canSeePay ? ', with what each day of work cost' : ''}. Weeks run Saturday to Friday.`}
      />

      <div className="mb-5">
        <PeriodPicker mode={mode} onMode={setMode} range={range} onChange={setRange} />
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Reports Filed" value={filed.length} sub={describeRange(range)} />
        <StatTile label="Approved" value={inRange.filter((r) => r.status === 'Approved').length} tone="green" />
        <StatTile label="Total Worker-Days" value={filed.reduce((s, r) => s + present(r), 0)} />
        {canSeePay
          ? <StatTile label="Total Amount" value={formatCurrency(total)} tone="amber" icon="rupee" sub="wages, foremen's days, overtime and TA" />
          : <StatTile label="Foremen" value={foremen.length} />}
      </div>

      <div className="space-y-6">
        {foremen.map((foreman) => {
          const reports = inRange
            .filter((r) => r.foremanId === foreman.id)
            .sort((a, b) => b.date.localeCompare(a.date))
          const rows = reports.map((r) => priced.get(r.id)).filter((r) => r !== undefined)
          const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0)
          return (
            <Section
              key={foreman.id}
              title={foreman.name}
              description={`${reports.length} report(s) in the period${canSeePay && rows.length ? ` · ${formatCurrency(sum((r) => r.total))}` : ''}`}
            >
              {reports.length === 0 ? (
                <EmptyState title="No reports filed in this period." />
              ) : (
                <Table head={[
                  'Date', 'Project', 'Workers', 'Hours', 'OT', 'Work Done',
                  ...(canSeePay ? ['Wages', 'Foreman', 'OT Pay', ...(ta ? ['TA'] : []), 'Amount'] : []),
                  'Status', '',
                ]}>
                  {reports.map((report) => {
                    const row = priced.get(report.id)
                    const money = (n?: number) => (row ? (n ? formatCurrency(n) : '—') : '—')
                    return (
                      <tr key={report.id} className="row-hover">
                        <td className="td tabular-nums font-medium text-stone-900">{formatDate(report.date)}</td>
                        <td className="td">
                          <span className="font-medium text-stone-900">{db.projects.find((p) => p.id === report.projectId)?.name ?? '—'}</span>
                          <span className="block text-xs text-stone-400"><SiteName name={report.siteLocation} /></span>
                        </td>
                        <td className="td tabular-nums">{present(report)}</td>
                        <td className="td tabular-nums">
                          {formatDuration(minutesBetween(report.startTime, report.endTime))}
                        </td>
                        <td className="td tabular-nums">{reportOvertime(report, overtime) ? formatOt(reportOvertime(report, overtime)) : '—'}</td>
                        <td className="td max-w-xs truncate">
                          {report.workDone.filter((w) => w.trim()).join('; ') || '—'}
                        </td>
                        {canSeePay && <>
                          <td className="td tabular-nums">{money(row?.wages)}</td>
                          <td className="td tabular-nums">{money(row?.foremanDay)}</td>
                          <td className="td tabular-nums">{money(row?.otPay)}</td>
                          {ta && <td className="td tabular-nums">{money(row?.ta)}</td>}
                          <td className="td tabular-nums font-semibold text-stone-900">{money(row?.total)}</td>
                        </>}
                        <td className="td"><StatusBadge status={report.status} /></td>
                        <td className="td">
                          <Link to={`/daily-reports/${report.id}`} className="text-sm font-semibold text-brand-700">
                            Open
                          </Link>
                        </td>
                      </tr>
                    )
                  })}
                  {canSeePay && rows.length > 0 && (
                    <tr className="bg-stone-50 font-semibold text-stone-900">
                      <td className="td">Total</td>
                      <td className="td text-stone-500">{rows.length} filed</td>
                      <td className="td tabular-nums">{sum((r) => r.workers)}</td>
                      <td className="td" />
                      <td className="td tabular-nums">{sum((r) => r.ot) ? formatOt(sum((r) => r.ot)) : '—'}</td>
                      <td className="td" />
                      <td className="td tabular-nums">{formatCurrency(sum((r) => r.wages))}</td>
                      <td className="td tabular-nums">{formatCurrency(sum((r) => r.foremanDay))}</td>
                      <td className="td tabular-nums">{formatCurrency(sum((r) => r.otPay))}</td>
                      {ta && <td className="td tabular-nums">{formatCurrency(sum((r) => r.ta))}</td>}
                      <td className="td tabular-nums">{formatCurrency(sum((r) => r.total))}</td>
                      <td className="td" />
                      <td className="td" />
                    </tr>
                  )}
                </Table>
              )}
            </Section>
          )
        })}
      </div>
    </div>
  )
}
