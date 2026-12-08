import { api } from '../api/client'
import { useDb } from '../state/useDb'
import { useSession } from '../state/session'
import { nowTime } from '../data/store'
import { formatDuration, formatTime, minutesBetween, today } from '../domain/format'
import { Icon } from './Icon'

/**
 * The signed-in person marks their own day: Check in on arrival, Check out on
 * leaving. It goes in the same attendance register the office keeps, marked
 * as self-marked; the office can still correct any day. A day the office has
 * already marked is shown as it is.
 */
export function SelfAttendanceCard({ className = '' }: { className?: string }) {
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
