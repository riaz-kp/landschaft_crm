import { api } from '../api/client'
import { useDb } from '../state/useDb'
import { useSession } from '../state/session'
import { nowTime } from '../data/store'
import { formatCurrency, formatDuration, formatTime, minutesBetween, today } from '../domain/format'
import { entryOvertime, formatOt, overtimePay, overtimeRule } from '../domain/overtime'
import { Icon } from './Icon'
import { TimeInput } from './TimeInput'

/**
 * The signed-in person marks their own day. Office staff Check in on arrival
 * and Check out on leaving; foremen set the times they started and finished
 * by hand. Either way it goes in the same attendance register the office
 * keeps, marked as self-marked; the office can still correct any day. A day
 * the office has already marked is shown as it is.
 */
export function SelfAttendanceCard({ className = '' }: { className?: string }) {
  const { roleKey } = useSession()
  return roleKey === 'foreman' ? <ManualTimesCard className={className} /> : <CheckInCard className={className} />
}

function CheckInCard({ className }: { className: string }) {
  const db = useDb()
  const { user } = useSession()
  const date = today()
  const entry = db.attendance.find((a) => a.kind === 'employee' && a.personId === user.id && a.date === date)
  const working = entry?.status === 'Present' || entry?.status === 'Half Day'
  const byOffice = entry && !entry.selfMarked
  const holiday = db.settings.holidays.includes(date) || new Date(`${date}T00:00:00`).getDay() === 0

  const checkIn = () => api.attendance.set('employee', user.id, date, { status: 'Present', checkIn: nowTime(), checkOut: '', selfMarked: true })
  const checkOut = () => api.attendance.set('employee', user.id, date, { checkOut: nowTime(), selfMarked: true })

  let text: React.ReactNode
  let action: React.ReactNode = null
  if (!entry) {
    text = holiday ? 'A holiday — check in if you are working today.' : 'Not marked yet. Check in when you start.'
    action = <button type="button" onClick={checkIn} className="btn-primary py-1.5 text-sm"><Icon name="check" className="h-4 w-4" /> Check in</button>
  } else if (!working) {
    text = <>{entry.status} today{byOffice && <span className="text-stone-400"> · marked by the office</span>}</>
  } else if (!entry.checkOut) {
    text = <>Checked in at <strong className="font-semibold text-stone-900">{formatTime(entry.checkIn ?? '')}</strong>{entry.status === 'Half Day' && ' · half day'}</>
    action = <button type="button" onClick={checkOut} className="btn-primary py-1.5 text-sm"><Icon name="logout" className="h-4 w-4" /> Check out</button>
  } else {
    text = <>
      <strong className="font-semibold text-stone-900">{formatTime(entry.checkIn ?? '')} – {formatTime(entry.checkOut)}</strong>
      {entry.checkIn && <> · {formatDuration(minutesBetween(entry.checkIn, entry.checkOut))}</>}
      {byOffice && <span className="text-stone-400"> · marked by the office</span>}
    </>
    // Left again after checking out: the latest time out counts.
    if (entry.selfMarked) action = <button type="button" onClick={checkOut} className="btn-secondary py-1.5 text-sm" title="Check out again at the current time">Update check-out</button>
  }

  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-2xl border border-stone-200 bg-white px-4 py-3 shadow-card ${className}`}>
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${working ? 'bg-brand-50 text-brand-700' : 'bg-stone-100 text-stone-500'}`}>
        <Icon name="clock" className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold uppercase tracking-wider text-stone-400">My attendance today</p>
        <p className="text-sm text-stone-600">{text}</p>
      </div>
      {action}
    </div>
  )
}

/**
 * A foreman's own day, as two times they pick: when they started and when
 * they finished. Picking either marks them present; each change saves at once.
 * A day the office marked as leave or absence is shown, not changed.
 */
function ManualTimesCard({ className }: { className: string }) {
  const db = useDb()
  const { user } = useSession()
  const date = today()
  const entry = db.attendance.find((a) => a.kind === 'employee' && a.personId === user.id && a.date === date)
  const working = entry?.status === 'Present' || entry?.status === 'Half Day'
  const byOffice = entry && !entry.selfMarked
  const holiday = db.settings.holidays.includes(date) || new Date(`${date}T00:00:00`).getDay() === 0

  const setTime = (key: 'checkIn' | 'checkOut', time: string) =>
    api.attendance.set('employee', user.id, date, working
      ? { [key]: time, selfMarked: true }
      // Not marked yet: mark present with only this time, so the other stays for them to set.
      : { status: 'Present', checkIn: '', checkOut: '', [key]: time, selfMarked: true })

  const checkIn = working ? entry?.checkIn ?? '' : ''
  const checkOut = working ? entry?.checkOut ?? '' : ''
  const overtime = overtimeRule(db)
  const ot = entry ? entryOvertime(entry, overtime) : 0
  const rule = overtime.on(entry?.date ?? today())
  const backwards = Boolean(checkIn && checkOut && checkOut <= checkIn)

  let note: React.ReactNode
  if (byOffice && !working) note = <>{entry.status} today <span className="text-stone-400">· marked by the office</span></>
  else if (backwards) note = <span className="text-red-600">The finish time is before the start.</span>
  else if (checkIn && checkOut) note = <>{formatDuration(minutesBetween(checkIn, checkOut))} today{entry?.status === 'Half Day' && ' · half day'}{byOffice && <span className="text-stone-400"> · marked by the office</span>}</>
  else if (checkIn) note = 'Set your finish time when you leave.'
  else note = holiday ? 'A holiday — set your times if you are working today.' : 'Set the time you started work.'

  return (
    <div className={`rounded-2xl border border-stone-200 bg-white px-4 py-3 shadow-card ${className}`}>
      <div className="flex items-center gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${working ? 'bg-brand-50 text-brand-700' : 'bg-stone-100 text-stone-500'}`}>
          <Icon name="clock" className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-400">My attendance today</p>
          <p className="text-sm text-stone-600">{note}</p>
        </div>
      </div>
      {ot > 0 && !backwards && (
        <p className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <span><strong className="font-semibold">{formatOt(ot)} overtime</strong> <span className="text-sky-700">· outside {formatTime(rule.start)} – {formatTime(rule.end)}</span></span>
          <strong className="shrink-0 whitespace-nowrap tabular-nums">+{formatCurrency(overtimePay(ot, rule))}</strong>
        </p>
      )}
      {!(byOffice && !working) && (
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-stone-500">Started</span>
            <TimeInput value={checkIn} onChange={(t) => setTime('checkIn', t)} ariaLabel="Time started" size="sm" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-stone-500">Finished</span>
            <TimeInput value={checkOut} onChange={(t) => setTime('checkOut', t)} ariaLabel="Time finished" size="sm" />
          </label>
        </div>
      )}
    </div>
  )
}
