import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../../api/client'
import {
  addDays, currentTime, formatDate, formatDuration, formatTime, minutesBetween, today,
} from '../../domain/format'
import { formatOt, overtimeRule, overtimeWhen, reportOvertime } from '../../domain/overtime'
import { crewName, crewOf, foremenAsWorkers } from '../../domain/workers'
import { PHOTO_SESSIONS, type DailyWorkReport, type ReportWorkerEntry } from '../../domain/types'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { RepeaterList } from '../../components/RepeaterList'
import { WorkerPicker } from '../../components/WorkerPicker'
import { PhotoGrid } from '../../components/PhotoGrid'
import { TimeInput } from '../../components/TimeInput'
import { Icon } from '../../components/Icon'
import { directionsUrl } from '../../components/mapLinks'
import { ConfirmDialog, ProgressBar, SiteName, StatusBadge } from '../../components/ui'
import { taAmount, taRuleText } from '../../domain/ta'

function FormSection({
  n, id, title, hint, done, optional, aside, children,
}: {
  n: number; id: string; title: string; hint?: string
  /** A section that is filled in shows a tick instead of its number. */
  done?: boolean
  optional?: boolean
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section id={id} className="scroll-mt-24 rounded-2xl border border-stone-200 bg-white p-4 shadow-card">
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold text-stone-900">
            <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums ${
              done ? 'bg-brand-600 text-white' : 'bg-stone-100 text-stone-500'
            }`}>
              {done ? <Icon name="check" className="h-3.5 w-3.5" /> : n}
            </span>
            {title}
            {optional && <span className="text-xs font-normal text-stone-400">optional</span>}
          </h2>
          {hint && <p className="mt-1 text-xs text-stone-500">{hint}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  )
}

/** Rounds the current time to the nearest five minutes. */
function nowRounded(): string {
  const [h, m] = currentTime().split(':').map(Number)
  const total = Math.min(23 * 60 + 55, Math.round((h * 60 + m) / 5) * 5)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/**
 * The paper daily work report, digitised section by section in the order the
 * client's own form uses. Everything the form asked a foreman to work out by
 * hand — the headcount, the hours — is calculated here instead.
 */
export function DailyWorkReportForm({ editId }: {
  /** The office correcting a filed report (the CEO, any day), instead of a foreman filling in today's. */
  editId?: string
} = {}) {
  const { projectId = '' } = useParams()
  const db = useDb()
  const { user } = useSession()
  const navigate = useNavigate()

  const office = Boolean(editId)
  const editing = editId ? db.reports.find((r) => r.id === editId) : undefined
  const project = db.projects.find((p) => p.id === (editing?.projectId ?? projectId))
  const [reportId, setReportId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DailyWorkReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adjustTimes, setAdjustTimes] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // Open the report being corrected, or today's report for this foreman and site.
  useEffect(() => {
    if (office) {
      if (editing && !draft) { setReportId(editing.id); setDraft(structuredClone(editing)) }
      return
    }
    if (!project) return
    const report = api.reports.draftFor(project.id, user.id, today())
    setReportId(report.id)
    setDraft(structuredClone(report))
  }, [project?.id, user.id, editId, Boolean(editing)]) // eslint-disable-line react-hooks/exhaustive-deps

  // Pull in a reviewer's decision if the report was approved or sent back.
  const stored = db.reports.find((r) => r.id === reportId)
  useEffect(() => {
    if (stored && draft && stored.status !== draft.status) {
      setDraft(structuredClone(stored))
    }
  }, [stored?.status])

  // Who has been on this foreman's sites in the last month, to list them first.
  const foremanId = draft?.foremanId ?? user.id
  // The site workers, and the other foremen, who often work on site as part of the crew.
  const workers = useMemo(
    () => [...db.workers.filter((w) => w.active), ...foremenAsWorkers(db.employees, foremanId)],
    [db.workers, db.employees, foremanId],
  )
  const crewIds = useMemo(
    () => crewOf(db.reports, foremanId, today()).filter((c) => c.lastDate >= addDays(today(), -30)).map((c) => c.workerId),
    [db.reports, foremanId],
  )
  const settings = db.settings
  const overtime = overtimeRule(db)

  if (!project || !draft) {
    return <p className="text-sm text-stone-500">Site not found.</p>
  }

  const foremanName = db.employees.find((e) => e.id === draft.foremanId)?.name ?? user.name
  // A foreman can change the report on its own day, submitted or not, until it is approved.
  // After that day only the CEO can, from the office side.
  const pastDay = draft.date !== today()
  const locked = !office && (draft.status === 'Approved' || pastDay)
  const correctors = db.employees.filter((e) => e.role === 'ceo').map((e) => e.name.split(' ')[0]).join(' or ') || 'the CEO'
  const backTo = office ? `/daily-reports/${draft.id}` : '/field'
  const presentWorkers = draft.attendance.filter((a) => a.present)
  const totalPresent = presentWorkers.length
  const regularMinutes = minutesBetween(draft.startTime, draft.endTime)
  const timingClash = Boolean(draft.startTime && draft.endTime && regularMinutes === 0)
  const adjusted = presentWorkers.filter((a) => a.checkIn || a.checkOut).length

  // The main sections, in form order, for the progress card and submit bar. None of them is
  // required: a report can go in with whatever the foreman has, and the PM sends it back if needed.
  const photosDone = PHOTO_SESSIONS.every((s) => draft.photos.some((p) => p.session === s))
  const steps = [
    { id: 'workers', label: 'Workers', done: totalPresent > 0 },
    { id: 'timing', label: 'Timing', done: regularMinutes > 0 },
    { id: 'work', label: 'Work done', done: draft.workDone.some((w) => w.trim()) },
    { id: 'photos', label: 'Photos', done: photosDone },
  ]
  const doneCount = steps.filter((s) => s.done).length
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  const patch = (changes: Partial<DailyWorkReport>) => {
    const next = { ...draft, ...changes }
    setDraft(next)
    setError(null)
    api.reports.save(next)
  }

  /**
   * A worker's check-in/out is only stored when the foreman overrides it —
   * otherwise it follows the day's work timing, which may be entered after
   * the workers were ticked.
   */
  const setAttendance = (attendance: ReportWorkerEntry[]) => {
    patch({
      attendance,
      // Keep the TA table in step with who is actually on site.
      ta: draft.ta.filter((t) => attendance.find((a) => a.workerId === t.workerId)?.present),
    })
  }

  const setWorkerTime = (workerId: string, key: 'checkIn' | 'checkOut', value: string) => patch({
    attendance: draft.attendance.map((a) => (a.workerId === workerId ? { ...a, [key]: value } : a)),
  })

  const setTaDistance = (workerId: string, km: number) => {
    const existing = draft.ta.find((t) => t.workerId === workerId)
    patch({
      ta: existing
        ? draft.ta.map((t) => (t.workerId === workerId ? { ...t, distanceKm: km } : t))
        : [...draft.ta, { workerId, distanceKm: km }],
    })
  }

  const workerName = (id: string) => crewName(id, db.workers, db.employees)

  const submit = () => {
    // Nothing is required. Only times that cannot be right are stopped: an end before the start.
    if (timingClash) return fail('The end time must be after the start time — fix it or clear one of them.', 'timing')
    setError(null)
    // A blank report opened today is only stored now, if nothing was filled in.
    api.reports.save(draft)
    api.reports.submit(draft.id, user.id)
    navigate('/field/submitted/' + draft.id)
  }

  /** Shows the problem and takes the foreman to the section that needs it. */
  function fail(message: string, section: string) {
    setError(message)
    jump(section)
  }

  return (
    <div className="space-y-4">
      <button onClick={() => navigate(backTo)} className="flex items-center gap-1.5 text-sm font-medium text-stone-500 hover:text-stone-800">
        <Icon name="back" className="h-4 w-4" /> {office ? 'Back to the report' : 'My Sites'}
      </button>

      {/* Report header — Date, Site, Foreman — and how far along it is */}
      <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-card">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-stone-900">Daily Work Report</h1>
            <p className="mt-0.5 truncate text-sm text-stone-500">
              <SiteName name={draft.siteLocation} /> · {project.name}
            </p>
            <a
              href={directionsUrl(project.siteCoords ?? project.siteLocation)}
              target="_blank" rel="noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-700"
            >
              <Icon name="map" className="h-3.5 w-3.5" /> Directions to site
            </a>
          </div>
          <StatusBadge status={draft.status} />
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-stone-100 pt-3 text-sm">
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-stone-500"><Icon name="calendar" className="h-3.5 w-3.5" /> Date</dt>
            <dd className="mt-0.5 font-medium text-stone-800">{formatDate(draft.date)}</dd>
          </div>
          <div>
            <dt className="flex items-center gap-1.5 text-xs text-stone-500"><Icon name="user" className="h-3.5 w-3.5" /> Foreman</dt>
            <dd className="mt-0.5 truncate font-medium text-stone-800">{foremanName}</dd>
          </div>
        </dl>

        {!locked && (
          <div className="mt-4 rounded-xl bg-stone-50 p-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-stone-700">{doneCount} of {steps.length} sections filled in · none required</span>
              <span className="text-stone-400">Saves as you go</span>
            </div>
            <ProgressBar value={(doneCount / steps.length) * 100} size="sm" />
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {steps.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => jump(s.id)}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
                    s.done ? 'bg-brand-100 text-brand-800' : 'bg-white text-stone-600 ring-1 ring-inset ring-stone-200'
                  }`}
                >
                  <Icon name={s.done ? 'check' : 'clock'} className="h-3 w-3" /> {s.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {draft.status === 'Sent Back' && draft.reviewNote && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
          <p className="text-sm font-semibold text-red-900">Sent back for correction</p>
          <p className="mt-1 text-sm text-red-800">{draft.reviewNote}</p>
        </div>
      )}

      <FormSection
        n={1} id="workers" title="Workers Present" done={totalPresent > 0}
        hint="Tick who was on site — the total is counted for you."
        aside={
          <span className="flex shrink-0 flex-col items-end rounded-xl bg-brand-50 px-3 py-1">
            <span className="text-2xl font-bold leading-tight tabular-nums text-brand-700">{totalPresent}</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-brand-800/70">present</span>
          </span>
        }
      >
        <WorkerPicker
          workers={workers}
          attendance={draft.attendance}
          onChange={setAttendance}
          disabled={locked}
          crewIds={crewIds}
        />
      </FormSection>

      <FormSection n={2} id="timing" title="Work Timing" done={regularMinutes > 0}>
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
          {([['startTime', 'Work started at'], ['endTime', 'Work ended at']] as const).map(([key, label]) => (
            <div key={key}>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="label">{label}</span>
                {!locked && (
                  <button type="button" onClick={() => patch({ [key]: nowRounded() })} className="text-xs font-semibold text-brand-700 hover:text-brand-800">
                    Now
                  </button>
                )}
              </div>
              <TimeInput value={draft[key]} onChange={(v) => patch({ [key]: v })} disabled={locked} ariaLabel={label} />
            </div>
          ))}
        </div>
        {timingClash && (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-red-700">
            <Icon name="alert" className="h-3.5 w-3.5" /> The end time must be after the start time.
          </p>
        )}

        <dl className="mt-4 grid grid-cols-3 divide-x divide-stone-200 rounded-xl bg-stone-50 py-2.5 text-center">
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">Hours</dt>
            <dd className="mt-0.5 font-bold tabular-nums text-stone-900">{regularMinutes ? formatDuration(regularMinutes) : '—'}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">Workers</dt>
            <dd className="mt-0.5 font-bold tabular-nums text-stone-900">{totalPresent}</dd>
          </div>
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">OT</dt>
            <dd className="mt-0.5 font-bold tabular-nums text-stone-900">
              {formatOt(reportOvertime(draft, overtime))}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-xs text-stone-400">
          {overtimeWhen(overtime.on(draft.date))} counts as overtime by itself, for you and each worker.
        </p>
      </FormSection>

      <FormSection n={3} id="work" title="Work Done Today" done={draft.workDone.some((w) => w.trim())}>
        <RepeaterList
          values={draft.workDone} onChange={(workDone) => patch({ workDone })}
          addLabel="Add Work" placeholder="e.g. Soil preparation completed"
          disabled={locked}
        />
      </FormSection>

      <FormSection
        n={4} id="issues" title="Issues / Delays" optional
        hint={'Leave as "Nothing" if the day ran clean. Anything else raises an alert for the Execution Project Manager.'}
      >
        <RepeaterList
          values={draft.issues} onChange={(issues) => patch({ issues })}
          addLabel="Add Issue" placeholder="Nothing" disabled={locked}
        />
      </FormSection>

      <FormSection n={5} id="plan" title="Next Day Plan" optional hint="Approved plans become tomorrow's tasks.">
        <RepeaterList
          values={draft.nextDayPlan} onChange={(nextDayPlan) => patch({ nextDayPlan })}
          addLabel="Add Plan" placeholder="e.g. Continue planting in the rear garden"
          disabled={locked}
        />
      </FormSection>

      <FormSection
        n={6} id="ta" title="TA" optional
        hint={settings.taEnabled
          ? `Km travelled for the day, yours and each worker's. ${taRuleText(settings)}.`
          : 'Km travelled for the day, yours and each worker\'s. TA is switched off in Settings, so no amount is worked out.'}
      >
        <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
            <li className="flex items-center gap-3 bg-stone-50/60 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm text-stone-800">{foremanName} <span className="text-xs text-stone-400">{office ? '(foreman)' : '(you, foreman)'}</span></span>
              <span className="flex shrink-0 items-center gap-1.5">
                <input
                  type="number" min={0} inputMode="decimal" value={draft.foremanKm || ''} placeholder="0" disabled={locked}
                  onChange={(e) => patch({ foremanKm: Number(e.target.value) || undefined })}
                  className="input w-20 py-1 text-right"
                  aria-label="Your distance"
                />
                <span className="text-sm text-stone-500">km</span>
              </span>
              {settings.taEnabled && (
                <span className="w-16 shrink-0 text-right text-sm font-medium tabular-nums">
                  ₹{taAmount(draft.foremanKm ?? 0, settings).toLocaleString('en-IN')}
                </span>
              )}
            </li>
            {presentWorkers.map((entry) => {
              const km = draft.ta.find((t) => t.workerId === entry.workerId)?.distanceKm ?? 0
              return (
                <li key={entry.workerId} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-stone-800">{workerName(entry.workerId)}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <input
                      type="number" min={0} inputMode="decimal" value={km || ''} placeholder="0" disabled={locked}
                      onChange={(e) => setTaDistance(entry.workerId, Number(e.target.value))}
                      className="input w-20 py-1 text-right"
                      aria-label={`Distance for ${workerName(entry.workerId)}`}
                    />
                    <span className="text-sm text-stone-500">km</span>
                  </span>
                  {settings.taEnabled && (
                    <span className="w-16 shrink-0 text-right text-sm font-medium tabular-nums">
                      ₹{taAmount(km, settings).toLocaleString('en-IN')}
                    </span>
                  )}
                </li>
              )
            })}
        </ul>
        {totalPresent === 0 && <p className="mt-2 text-xs text-stone-400">Workers show here once they are ticked present.</p>}
      </FormSection>

      <FormSection
        n={7} id="attendance" title="Attendance"
        hint="Linked automatically to date, site, foreman, project and worker."
      >
        {totalPresent === 0 ? (
          <p className="text-sm text-stone-400">No workers marked present.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-stone-50 px-3 py-2.5 text-sm">
              <span className="text-stone-600">
                {adjusted === 0
                  ? <>All {totalPresent} follow the work timing{regularMinutes > 0 && <> — {formatTime(draft.startTime)} to {formatTime(draft.endTime)}</>}.</>
                  : <>{adjusted} of {totalPresent} have their own times.</>}
              </span>
              {!locked && (
                <button type="button" onClick={() => setAdjustTimes(!adjustTimes)} className="text-xs font-semibold text-brand-700">
                  {adjustTimes ? 'Done' : 'Adjust individual times'}
                </button>
              )}
            </div>
            {(adjustTimes || (locked && adjusted > 0)) && (
              <div className="mt-3 space-y-2">
                {presentWorkers.map((entry) => {
                  const own = Boolean(entry.checkIn || entry.checkOut)
                  return (
                    <div key={entry.workerId} className={`rounded-xl border px-3 py-2 ${own ? 'border-amber-200 bg-amber-50/40' : 'border-stone-200'}`}>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-stone-800">
                          {workerName(entry.workerId)}
                          {reportOvertime(draft, overtime, entry.workerId) > 0 && <span className="ml-1.5 text-xs font-semibold text-sky-700">+{formatOt(reportOvertime(draft, overtime, entry.workerId))} OT</span>}
                        </span>
                        {own && !locked && (
                          <button
                            type="button"
                            onClick={() => patch({
                              attendance: draft.attendance.map((a) =>
                                a.workerId === entry.workerId ? { ...a, checkIn: undefined, checkOut: undefined } : a),
                            })}
                            className="shrink-0 text-xs font-semibold text-stone-500 hover:text-stone-800"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <TimeInput
                          size="sm" value={entry.checkIn || draft.startTime} disabled={locked}
                          onChange={(v) => setWorkerTime(entry.workerId, 'checkIn', v)}
                          ariaLabel={`Check-in for ${workerName(entry.workerId)}`}
                        />
                        <TimeInput
                          size="sm" value={entry.checkOut || draft.endTime} disabled={locked}
                          onChange={(v) => setWorkerTime(entry.workerId, 'checkOut', v)}
                          ariaLabel={`Check-out for ${workerName(entry.workerId)}`}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </FormSection>

      <FormSection
        n={8} id="photos" title="Site Photos"
        done={photosDone}
        optional
        hint="Photograph the site in the morning before work starts and in the evening when it ends. The report can go in without them."
      >
        <div className="space-y-4">
          {PHOTO_SESSIONS.map((session) => {
            const count = draft.photos.filter((p) => p.session === session).length
            return (
              <div key={session} className={`rounded-xl border p-3 ${count ? 'border-brand-200 bg-brand-50/40' : 'border-stone-200'}`}>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="flex items-center gap-2 text-sm font-semibold text-stone-800">
                    <Icon name={session === 'Morning' ? 'sun' : 'moon'} className={`h-4 w-4 ${session === 'Morning' ? 'text-amber-500' : 'text-violet-500'}`} />
                    {session} photo
                    <span className="hidden text-xs font-normal text-stone-400 min-[400px]:inline">{session === 'Morning' ? 'before work starts' : 'at the end of the day'}</span>
                  </p>
                  {count > 0
                    ? <span className="flex items-center gap-1 text-xs font-semibold text-brand-700"><Icon name="check" className="h-3.5 w-3.5" /> {count} added</span>
                    : <span className="text-xs font-medium text-stone-400">Not added</span>}
                </div>
                <PhotoGrid photos={draft.photos} session={session} onChange={(photos) => patch({ photos })} disabled={locked} />
              </div>
            )
          })}
        </div>
      </FormSection>

      {office ? (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 lg:bottom-4 -mx-1 flex items-center gap-3 rounded-2xl border border-stone-200 bg-white/95 p-3 shadow-lift backdrop-blur">
          <span className="min-w-0 flex-1 text-xs text-stone-500">
            Correcting {foremanName}'s report of {formatDate(draft.date)}. Changes save as you go; the status stays <strong className="font-semibold text-stone-700">{draft.status}</strong>.
          </span>
          <button onClick={() => setDeleting(true)} className="btn-danger shrink-0 px-3 py-2.5" aria-label="Delete this report">
            <Icon name="trash" className="h-4 w-4" /> <span className="hidden sm:inline">Delete</span>
          </button>
          <button onClick={() => navigate(backTo)} className="btn-primary shrink-0 px-5 py-2.5">Done</button>
        </div>
      ) : locked ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-4 text-center shadow-card">
          <p className="text-sm font-semibold text-stone-700">
            {draft.status === 'Approved' ? 'This report has been approved.' : `This report was for ${formatDate(draft.date)}.`}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            {draft.submittedAt && <>Submitted by {foremanName} at {formatTime(draft.submittedAt)}. </>}
            Only {correctors} can change it now.
          </p>
        </div>
      ) : draft.status === 'Submitted' ? (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-1 rounded-2xl border border-stone-200 bg-white/95 p-3 shadow-lift backdrop-blur">
          {error && (
            <p className="mb-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-red-600" /> {error}
            </p>
          )}
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 text-xs text-stone-500">
              Submitted{draft.submittedAt && ` at ${formatTime(draft.submittedAt)}`}. You can still change it today — changes save as you go.
            </span>
            <button onClick={submit} className="btn-primary shrink-0 px-5 py-3">Update report</button>
          </div>
        </div>
      ) : (
        // Stays in reach above the tab bar while the foreman scrolls the form.
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10 -mx-1 rounded-2xl border border-stone-200 bg-white/95 p-3 shadow-lift backdrop-blur">
          {error && (
            <p className="mb-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-red-600" /> {error}
            </p>
          )}
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 text-xs text-stone-500">
              {doneCount === steps.length
                ? <span className="font-semibold text-brand-700">All filled in</span>
                : <>Not filled in: {steps.filter((s) => !s.done).map((s) => s.label).join(', ')}. You can still submit.</>}
            </span>
            <button onClick={submit} className="btn-primary shrink-0 px-5 py-3">
              Submit report
            </button>
          </div>
        </div>
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete this daily report?"
          confirmLabel="Delete report"
          onClose={() => setDeleting(false)}
          onConfirm={() => { api.reports.remove(draft.id, user.id); navigate('/daily-reports', { replace: true }) }}
          message={<>
            <p>
              <strong className="font-semibold text-stone-800">{foremanName}'s report of {formatDate(draft.date)}</strong> for {project.name} is
              removed for good, with its photos and any issues it raised.
            </p>
            {totalPresent > 0 && (
              <p className="mt-2">
                The {totalPresent} worker{totalPresent === 1 ? '' : 's'} marked present on it lose{totalPresent === 1 ? 's' : ''} that day's attendance, unless it is also marked in the register or on another report.
              </p>
            )}
          </>}
        />
      )}
    </div>
  )
}
