import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { PermissionMatrixEditor } from './PermissionMatrix'
import { DocumentSettingsSection } from './DocumentSettings'
import { DESIGN_PHASES, PHASE_LABELS, type Settings, type SlabDue } from '../../domain/types'
import { SLAB_DUE_LABELS } from '../../domain/workflow'
import { DEFAULT_DESIGN_SPLIT, DESIGN_PAYMENT_POINTS } from '../../domain/designPhases'
import {
  PageHeader, Section, Field, Checkbox, Badge, ProgressBar, Modal, Tabs,
} from '../../components/ui'
import { Icon } from '../../components/Icon'
import { TimeInput } from '../../components/TimeInput'
import { workerSkills } from '../../domain/workers'
import { formatOt, overtimeMinutes, overtimePay, overtimeRuleText } from '../../domain/overtime'
import { formatCurrency, formatDuration, formatTime, minutesBetween } from '../../domain/format'
import { DEMO_MODE } from '../../lib/supabase'
import { resetDemo } from '../../data/demo'
import { useSession } from '../../state/session'
import {
  collectionLabel, downloadBackup, makeBackup, readBackup, restoreBackup, restorePlan, type BackupFile,
} from '../../data/backup'
import { formatDateLong } from '../../domain/format'
import { taAmount, taRuleText } from '../../domain/ta'

/** The company's standard design payment structure. */
const SPLIT_PRESETS: { label: string; split: Settings['designPaymentSplit'] }[] = [
  { label: 'Standard — 50 / 20 / 10 / 10 / 10', split: { ...DEFAULT_DESIGN_SPLIT } },
]

type SettingsTab =
  | 'permissions' | 'hours' | 'overtime' | 'design' | 'slabs' | 'ta' | 'reports' | 'skills' | 'maintenance' | 'documents' | 'backup' | 'demo'

const TAB_LABELS: Record<SettingsTab, string> = {
  permissions: 'Roles & Permissions',
  hours: 'Working Hours',
  overtime: 'Overtime',
  design: 'Design Payments',
  slabs: 'Execution Slabs',
  ta: 'TA',
  reports: 'Daily Work Report',
  skills: 'Worker Skills',
  maintenance: 'Maintenance',
  documents: 'BOQ & Quotation',
  backup: 'Backup & Restore',
  demo: 'Demo Data',
}

/**
 * Everything the client asked to stay flexible rather than be assumed —
 * the design payment split, TA calculation, and the photo requirement.
 */
export function SettingsPage() {
  const db = useDb()
  const { can } = usePermissions()
  const editable = can('Settings', 'edit')
  const [draft, setDraft] = useState<Settings>(() => structuredClone(db.settings))
  const [saved, setSaved] = useState(false)
  // Each section is its own tab; ?tab=documents opens one directly and survives a reload.
  const [params, setParams] = useSearchParams()
  const tabKeys = (Object.keys(TAB_LABELS) as SettingsTab[])
    .filter((key) => (key !== 'backup' || editable) && (key !== 'demo' || DEMO_MODE))
  const asked = params.get('tab') as SettingsTab | null
  const tab: SettingsTab = asked && tabKeys.includes(asked) ? asked : 'permissions'
  const setTab = (key: SettingsTab) => setParams(key === 'permissions' ? {} : { tab: key }, { replace: true })

  const splitTotal = DESIGN_PHASES.reduce((sum, key) => sum + draft.designPaymentSplit[key], 0)
  const splitOk = splitTotal === 100
  const slabs = draft.executionPaymentSlabs
  const slabTotal = slabs.reduce((sum, s) => sum + s.percent, 0)
  const slabsOk = slabTotal === 100 && slabs.every((s) => s.label.trim())
  const setSlab = (i: number, change: Partial<Settings['executionPaymentSlabs'][number]>) =>
    patch({ executionPaymentSlabs: slabs.map((s, j) => (j === i ? { ...s, ...change } : s)) })
  const hours = draft.workHours
  const hoursProblem = (h: Settings['workHours']) => h.end <= h.start
    ? 'The working day must end after it starts'
    : h.halfDayEnd <= h.start || h.halfDayEnd >= h.end
      ? 'A half day must end between the start and end of the working day'
      : null
  const hoursError = hoursProblem(hours)
  const crewHours = draft.crewHours
  const crewError = hoursProblem(crewHours)
  const otRule = { ...crewHours, ratePerHour: draft.otRatePerHour }
  const otExample = overtimeMinutes([{ from: crewHours.start, to: '19:30' }], crewHours) / 60
  const stagesOk = draft.documents.paymentStages.reduce((sum, s) => sum + s.percent, 0) === 100
  const problem = !splitOk ? 'the payment split must total 100%'
    : !slabsOk ? 'the execution slabs must each have a name and total 100%'
    : !stagesOk ? 'the quotation payment stages must total 100%'
    : hoursError ? hoursError.toLowerCase()
    : crewError ? `for execution workers, ${crewError.toLowerCase()}` : null
  // The tab to fix it on.
  const problemTab: SettingsTab | null = !splitOk ? 'design' : !slabsOk ? 'slabs' : !stagesOk ? 'documents' : hoursError ? 'hours' : crewError ? 'overtime' : null
  const valid = !problem

  const patch = (changes: Partial<Settings>) => {
    setDraft({ ...draft, ...changes })
    setSaved(false)
  }

  const save = () => {
    if (!valid) return
    // Holidays are marked from the attendance register and skills are saved as
    // they are edited, so keep whatever is stored now for both.
    api.settings.save({ ...draft, holidays: db.settings.holidays, workerSkills: db.settings.workerSkills })
    setSaved(true)
  }

  // Past overtime rules are written as the settings are saved, not edited here.
  const { holidays: _a, workerSkills: _c, otPast: _e, ...draftRest } = draft
  const { holidays: _b, workerSkills: _d, otPast: otPast = [], ...storedRest } = db.settings
  const dirty = JSON.stringify(draftRest) !== JSON.stringify(storedRest)

  return (
    <div className="mx-auto max-w-5xl pb-20">
      <PageHeader
        title="Settings"
        subtitle="Roles and permissions, and the parts of the system the client asked to keep configurable."
        actions={!editable && <Badge tone="stone">Read only for your role</Badge>}
      />

      <Tabs<SettingsTab> tabs={tabKeys.map((key) => ({ key, label: TAB_LABELS[key] }))} active={tab} onChange={setTab} />

      {tab === 'permissions' && <Section
        title="Roles & Permissions"
        description="Tick what each role may view, create, edit and delete in every module. Changes apply to everyone with that role once saved."
        className="mb-6"
      >
        <div className="px-5 pt-4 pb-5">
          <PermissionMatrixEditor
            value={draft.permissions}
            onChange={(permissions) => patch({ permissions })}
            disabled={!editable}
          />
        </div>
      </Section>}

      {tab === 'hours' && <Section
        title="Working Hours"
        description="The office's normal working day; execution workers and foremen have theirs under Overtime. Marking someone present in Attendance fills these in as their time in and out — any day can still be changed there."
        className="mb-6"
      >
        <div className="px-5 py-5">
          <div className="grid gap-4 sm:grid-cols-3">
            {([
              ['start', 'Day starts', 'Time in for a present or half day.'],
              ['end', 'Day ends', 'Time out for a full day.'],
              ['halfDayEnd', 'Half day ends', 'Time out for a half day.'],
            ] as const).map(([key, label, hint]) => (
              <div key={key}>
                <span className="label">{label}</span>
                <div className="mt-1.5">
                  <TimeInput
                    value={hours[key]}
                    onChange={(v) => patch({ workHours: { ...hours, [key]: v } })}
                    disabled={!editable}
                    ariaLabel={label}
                    step={15}
                  />
                </div>
                <p className="mt-1 text-xs text-stone-400">{hint}</p>
              </div>
            ))}
          </div>
          {hoursError ? (
            <p className="mt-4 rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-700">{hoursError}.</p>
          ) : (
            <p className="mt-4 flex flex-wrap gap-x-6 gap-y-1 rounded-lg bg-brand-50 px-3 py-2.5 text-sm text-brand-900">
              <span>Full day <strong className="tabular-nums">{formatDuration(minutesBetween(hours.start, hours.end))}</strong></span>
              <span>Half day <strong className="tabular-nums">{formatDuration(minutesBetween(hours.start, hours.halfDayEnd))}</strong></span>
            </p>
          )}
        </div>
      </Section>}

      {tab === 'overtime' && <Section
        title="Overtime"
        description="The working day of the execution workers and foremen. Time they work before it starts or after it ends is overtime, worked out from the times on the daily reports and the attendance register, and added to their pay."
        className="mb-6"
      >
        <div className="space-y-5 px-5 py-5">
          <div className="grid gap-4 sm:grid-cols-3">
            {([
              ['start', 'Day starts', 'Time worked before this is overtime.'],
              ['end', 'Day ends', 'Time worked after this is overtime.'],
              ['halfDayEnd', 'Half day ends', 'Time out filled in for a half day.'],
            ] as const).map(([key, label, hint]) => (
              <div key={key}>
                <span className="label">{label}</span>
                <div className="mt-1.5">
                  <TimeInput
                    value={crewHours[key]}
                    onChange={(v) => patch({ crewHours: { ...crewHours, [key]: v } })}
                    disabled={!editable}
                    ariaLabel={`${label} for execution workers`}
                    step={15}
                  />
                </div>
                <p className="mt-1 text-xs text-stone-400">{hint}</p>
              </div>
            ))}
          </div>
          <Field label="Overtime pay per hour" hint="On top of the daily wage or salary. Part hours are paid by the minute. 0 records overtime without paying it.">
            <div className="flex items-center gap-2">
              <span className="text-sm text-stone-500">₹</span>
              <input
                type="number" min={0} step={10} disabled={!editable} value={draft.otRatePerHour}
                onChange={(e) => patch({ otRatePerHour: Math.max(0, Number(e.target.value)) })}
                className="input w-32" aria-label="Overtime pay per hour"
              />
              <span className="text-sm text-stone-500">an hour</span>
            </div>
          </Field>
          {crewError ? (
            <p className="rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-700">{crewError}.</p>
          ) : (
            <p className="rounded-xl bg-stone-50 px-3 py-2.5 text-sm text-stone-600">
              {overtimeRuleText(otRule)}. Someone who works {formatTime(crewHours.start)} to 07:30 PM gets {formatOt(otExample)} of overtime, {formatCurrency(overtimePay(otExample, otRule))}.
              A change counts from the day you save it. Earlier days keep the hours and rate they had.
            </p>
          )}
          {otPast.length > 0 && (
            <div>
              <p className="label mb-2">Earlier rules</p>
              <ul className="space-y-1 text-sm text-stone-600">
                {[...otPast].reverse().map((p) => (
                  <li key={p.until}>Up to {formatDateLong(p.until)}: {overtimeRuleText(p)}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Section>}

      {tab === 'design' && <Section
        title="Design Payment Structure"
        description="How the design value is split across the five phases. Each phase is collected up front: the concept as the advance once the scope is confirmed, the presentation once the concept is finished, each detailing phase once the one before is finished, and the documentation last. Must total 100%."
        className="mb-6"
      >
        <div className="px-5 py-5">
          {editable && (
            <div className="mb-5 flex flex-wrap gap-2">
              {SPLIT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  onClick={() => patch({ designPaymentSplit: { ...preset.split } })}
                  className="btn-secondary py-1.5 text-xs"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-4">
            {DESIGN_PHASES.map((key) => (
              <div key={key} className="flex items-center gap-4">
                <span className="w-40 shrink-0">
                  <span className="block text-sm text-stone-700">{PHASE_LABELS[key]}</span>
                  <span className="block text-xs text-stone-400">{DESIGN_PAYMENT_POINTS[key]}</span>
                </span>
                <div className="min-w-0 flex-1">
                  <ProgressBar value={draft.designPaymentSplit[key]} />
                </div>
                <div className="flex w-24 shrink-0 items-center gap-1.5">
                  <input
                    type="number" min={0} max={100} disabled={!editable}
                    value={draft.designPaymentSplit[key]}
                    onChange={(e) => patch({
                      designPaymentSplit: {
                        ...draft.designPaymentSplit,
                        [key]: Math.max(0, Math.min(100, Number(e.target.value))),
                      },
                    })}
                    className="input py-1 text-right"
                    aria-label={`${PHASE_LABELS[key]} percentage`}
                  />
                  <span className="text-sm text-stone-500">%</span>
                </div>
              </div>
            ))}
          </div>

          <div className={`mt-4 flex items-center justify-between rounded-lg px-3 py-2.5 ${
            splitOk ? 'bg-brand-50' : 'bg-red-50'
          }`}>
            <span className={`text-sm font-medium ${splitOk ? 'text-brand-900' : 'text-red-900'}`}>
              Total
            </span>
            <span className={`text-sm font-bold tabular-nums ${splitOk ? 'text-brand-700' : 'text-red-700'}`}>
              {splitTotal}%
            </span>
          </div>
          {!splitOk && (
            <p className="mt-2 text-sm text-red-700">
              The split must total exactly 100% before it can be saved.
            </p>
          )}
        </div>
      </Section>}

      {tab === 'slabs' && <Section
        title="Execution Payment Slabs"
        description="The stages Accounts collects an execution project's value in, in order: each slab's name, the point it falls due, and its share. Accounts is told on their bell as soon as a project reaches that point. Must total 100%."
        className="mb-6"
      >
        <div className="px-5 py-5">
          <div className="space-y-3">
            {slabs.map((slab, i) => (
              <div key={i} className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
                <span className="w-6 shrink-0 text-right text-sm tabular-nums text-stone-400">{i + 1}</span>
                <input
                  className="input min-w-0 flex-1" value={slab.label} disabled={!editable}
                  onChange={(e) => setSlab(i, { label: e.target.value })} aria-label={`Slab ${i + 1} name`}
                />
                <select
                  className="input order-last ml-9 w-full py-1.5 sm:order-none sm:ml-0 sm:w-60 sm:shrink-0" value={slab.dueAt} disabled={!editable}
                  onChange={(e) => setSlab(i, { dueAt: e.target.value as SlabDue })} aria-label={`Slab ${i + 1}: due when`}
                  title="When this slab falls due"
                >
                  {(Object.keys(SLAB_DUE_LABELS) as SlabDue[]).map((due) => (
                    <option key={due} value={due}>{SLAB_DUE_LABELS[due]}</option>
                  ))}
                </select>
                <div className="flex w-24 shrink-0 items-center gap-1.5">
                  <input
                    type="number" min={0} max={100} disabled={!editable} value={slab.percent}
                    onChange={(e) => setSlab(i, { percent: Math.max(0, Math.min(100, Number(e.target.value))) })}
                    className="input py-1 text-right" aria-label={`Slab ${i + 1} percentage`}
                  />
                  <span className="text-sm text-stone-500">%</span>
                </div>
                {editable && (
                  <button
                    type="button" className="btn-icon" disabled={slabs.length <= 1} aria-label={`Remove slab ${i + 1}`}
                    onClick={() => patch({ executionPaymentSlabs: slabs.filter((_, j) => j !== i) })}
                  >
                    <Icon name="trash" className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {editable && (
            <button
              type="button" className="btn-secondary mt-4 py-1.5 text-xs"
              onClick={() => patch({ executionPaymentSlabs: [...slabs, { label: '', percent: 0, dueAt: 'completed' }] })}
            >
              <Icon name="plus" className="h-4 w-4" /> Add slab
            </button>
          )}
          <div className={`mt-4 flex items-center justify-between rounded-lg px-3 py-2.5 ${slabsOk ? 'bg-brand-50' : 'bg-red-50'}`}>
            <span className={`text-sm font-medium ${slabsOk ? 'text-brand-900' : 'text-red-900'}`}>Total</span>
            <span className={`text-sm font-bold tabular-nums ${slabsOk ? 'text-brand-700' : 'text-red-700'}`}>{slabTotal}%</span>
          </div>
          {!slabsOk && (
            <p className="mt-2 text-sm text-red-700">Every slab needs a name, and the slabs must total exactly 100% before they can be saved.</p>
          )}
        </div>
      </Section>}

      {tab === 'ta' && <Section
        title="TA"
        description="Travel allowance for the execution workers and foremen, from the km the foreman records on each daily report. It is added to their pay."
        className="mb-6"
      >
        <div className="space-y-4 px-5 py-5">
          <Checkbox
            checked={draft.taEnabled}
            disabled={!editable}
            label="Pay TA on the recorded distance"
            onChange={(taEnabled) => patch({ taEnabled })}
          />
          {draft.taEnabled && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Rate per km" hint="For each km past the free distance.">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-stone-500">₹</span>
                  <input
                    type="number" min={0} step={0.5} disabled={!editable} value={draft.taRatePerKm}
                    onChange={(e) => patch({ taRatePerKm: Math.max(0, Number(e.target.value)) })}
                    className="input w-32"
                  />
                  <span className="text-sm text-stone-500">per km</span>
                </div>
              </Field>
              <Field label="Free distance a day" hint="TA starts after this many km in a day. 0 pays from the first km.">
                <div className="flex items-center gap-2">
                  <input
                    type="number" min={0} disabled={!editable} value={draft.taFreeKm}
                    onChange={(e) => patch({ taFreeKm: Math.max(0, Number(e.target.value)) })}
                    className="input w-32"
                  />
                  <span className="text-sm text-stone-500">km</span>
                </div>
              </Field>
              <p className="rounded-xl bg-stone-50 px-3 py-2.5 text-sm text-stone-600 sm:col-span-2">
                {taRuleText(draft)}. A worker who travels 45 km in a day gets {formatCurrency(taAmount(45, draft))}; 25 km gets {formatCurrency(taAmount(25, draft))}.
                Two sites on one day count as one day's distance. It shows on the worker's Wages tab, the weekly attendance report and the foreman's Pay screen.
              </p>
            </div>
          )}
          {!draft.taEnabled && (
            <p className="text-sm text-stone-500">
              Foremen still record distance; no TA is worked out or added to pay.
            </p>
          )}
        </div>
      </Section>}

      {tab === 'reports' && <Section title="Daily Work Report" className="mb-6">
        <div className="space-y-4 px-5 py-5">
          <p className="text-sm text-stone-500">Nothing on the report is required: a foreman can submit with whatever they have, and the Execution PM sends it back if something is missing.</p>
          <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-4">
            <p className="label">Photo compression</p>
            <p className="mt-1 text-xs text-stone-500">
              Photos are shrunk on the foreman's phone before upload, so a 4–8 MB camera picture becomes a few hundred KB.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <Field label="Longest side" hint="Pixels. 1600 keeps detail for site records.">
                <div className="flex items-center gap-2">
                  <input
                    type="number" min={640} max={4000} step={80} disabled={!editable} value={draft.photoMaxPx}
                    onChange={(e) => patch({ photoMaxPx: Math.max(640, Math.min(4000, Number(e.target.value))) })}
                    className="input w-28"
                  />
                  <span className="text-sm text-stone-500">px</span>
                </div>
              </Field>
              <Field label="Target size" hint="Quality steps down until each photo is under this.">
                <div className="flex items-center gap-2">
                  <input
                    type="number" min={80} max={2000} step={20} disabled={!editable} value={draft.photoMaxKb}
                    onChange={(e) => patch({ photoMaxKb: Math.max(80, Math.min(2000, Number(e.target.value))) })}
                    className="input w-28"
                  />
                  <span className="text-sm text-stone-500">KB per photo</span>
                </div>
              </Field>
            </div>
          </div>
        </div>
      </Section>}

      {tab === 'skills' && <WorkerSkills editable={editable || can('Employees', 'edit')} />}

      {tab === 'maintenance' && <Section title="Maintenance" className="mb-6">
        <div className="px-5 py-5">
          <Field label="Free maintenance period" hint="Runs from handover, before any AMC begins.">
            <div className="flex items-center gap-2">
              <input
                type="number" min={0} disabled={!editable} value={draft.freeMaintenanceMonths}
                onChange={(e) => patch({ freeMaintenanceMonths: Math.max(0, Number(e.target.value)) })}
                className="input w-24"
              />
              <span className="text-sm text-stone-500">month(s)</span>
            </div>
          </Field>
        </div>
      </Section>}

      {tab === 'documents' && (
        <DocumentSettingsSection value={draft.documents} onChange={(documents) => patch({ documents })} disabled={!editable} />
      )}

      {tab === 'backup' && editable && <BackupRestore />}

      {editable && (dirty || saved) && (
        <div className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-30 border-t border-stone-200 bg-white/95 backdrop-blur lg:bottom-0 lg:left-64">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            {saved && !dirty ? (
              <span className="flex items-center gap-1.5 text-sm font-medium text-brand-700">
                <Icon name="check" className="h-4 w-4" /> Settings saved
              </span>
            ) : (
              <span className="text-sm text-stone-600">
                You have unsaved changes{problem && <span className="font-medium text-red-700"> — {problem}</span>}.
                {problemTab && problemTab !== tab && (
                  <button type="button" onClick={() => setTab(problemTab)} className="ml-1.5 font-semibold text-brand-700 hover:underline">
                    Go to {TAB_LABELS[problemTab]}
                  </button>
                )}
              </span>
            )}
            <div className="flex gap-2">
              {dirty && (
                <button onClick={() => { setDraft(structuredClone(db.settings)); setSaved(false) }} className="btn-secondary">
                  Discard
                </button>
              )}
              <button onClick={save} disabled={!valid || !dirty} className="btn-primary">Save settings</button>
            </div>
          </div>
        </div>
      )}

      {tab === 'demo' && DEMO_MODE && (
        <Section title="Demo Data" description="Restore the sample data." className="mb-6">
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-5">
            <p className="text-sm text-stone-500">
              Reports you submit and projects you create in the demo are kept in this browser.
              Resetting clears them and restores the original sample data.
            </p>
            <button onClick={resetDemo} className="btn-danger shrink-0">
              Reset demo data
            </button>
          </div>
        </Section>
      )}
    </div>
  )
}

/**
 * The skills offered when adding a site worker. New ones also arrive from the
 * worker form; here they can be renamed (every worker with it follows) or
 * removed once nobody has them. Changes save straight away.
 */
function WorkerSkills({ editable }: { editable: boolean }) {
  const db = useDb()
  const [adding, setAdding] = useState('')
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null)
  const skills = workerSkills(db)
  const count = (skill: string) => db.workers.filter((w) => w.skill === skill).length

  const add = () => {
    if (!adding.trim()) return
    api.workers.addSkill(adding)
    setAdding('')
  }

  return (
    <Section
      title="Worker Skills"
      description="Trades offered when adding an execution worker. Skills added from the worker form appear here too."
      className="mb-6"
    >
      <div className="space-y-4 px-5 py-5">
        <div className="flex flex-wrap gap-2">
          {skills.map((skill) => {
            const n = count(skill)
            if (renaming?.from === skill) {
              return (
                <form
                  key={skill}
                  onSubmit={(e) => { e.preventDefault(); api.workers.renameSkill(skill, renaming.to); setRenaming(null) }}
                  className="flex items-center gap-1"
                >
                  <input
                    autoFocus
                    className="input w-44 py-1 text-sm"
                    value={renaming.to}
                    onChange={(e) => setRenaming({ from: skill, to: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null) }}
                    aria-label={`New name for ${skill}`}
                  />
                  <button type="submit" className="btn-icon text-brand-700" aria-label="Save name"><Icon name="check" className="h-4 w-4" /></button>
                  <button type="button" onClick={() => setRenaming(null)} className="btn-icon" aria-label="Cancel"><Icon name="x" className="h-4 w-4" /></button>
                </form>
              )
            }
            return (
              <span key={skill} className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white py-1 pl-3 pr-1 text-sm text-stone-700">
                {skill}
                <span className="rounded-full bg-stone-100 px-1.5 text-[11px] tabular-nums text-stone-500" title={`${n} worker${n === 1 ? '' : 's'}`}>{n}</span>
                {editable && (
                  <>
                    <button onClick={() => setRenaming({ from: skill, to: skill })} className="btn-icon h-6 w-6" aria-label={`Rename ${skill}`} title="Rename">
                      <Icon name="edit" className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => api.workers.removeSkill(skill)}
                      disabled={n > 0}
                      className="btn-icon h-6 w-6 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-stone-500"
                      aria-label={`Remove ${skill}`}
                      title={n > 0 ? 'In use — rename it, or change those workers first' : 'Remove'}
                    >
                      <Icon name="x" className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </span>
            )
          })}
        </div>
        {editable && (
          <form onSubmit={(e) => { e.preventDefault(); add() }} className="flex max-w-md gap-2">
            <input className="input" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="New skill, e.g. Stone Carver" aria-label="New skill" />
            <button type="submit" disabled={!adding.trim()} className="btn-secondary shrink-0"><Icon name="plus" className="h-4 w-4" /> Add</button>
          </form>
        )}
      </div>
    </Section>
  )
}

/**
 * Backup and restore of everything in the CRM. A backup is one .json file
 * saved to this device. Restoring asks for the word RESTORE, saves a backup of
 * the data as it is now first, then lays the chosen backup over it.
 */
function BackupRestore() {
  const { user } = useSession()
  const [chosen, setChosen] = useState<BackupFile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const choose = async (file?: File) => {
    setError(null)
    setDone(null)
    if (!file) return
    try {
      setChosen(await readBackup(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that file.')
    }
  }

  return (
    <Section
      title="Backup & Restore"
      description="Download everything in the CRM as one file, or put the data back as it was in an earlier backup."
      className="mb-6"
    >
      <div className="grid gap-4 px-5 py-5 sm:grid-cols-2">
        <div className="rounded-xl border border-stone-200 p-4">
          <p className="flex items-center gap-2 font-medium text-stone-900"><Icon name="upload" className="h-4 w-4 rotate-180 text-brand-600" /> Backup</p>
          <p className="mt-1 text-sm text-stone-500">
            Saves projects, clients, tasks, documents, attendance, payments, settings and the rest to a .json file on this device.
            Photos and files stay in storage; the backup keeps their links.
          </p>
          <button type="button" className="btn-primary mt-3" onClick={() => downloadBackup(makeBackup(user.name))}>
            Download backup
          </button>
        </div>
        <div className="rounded-xl border border-stone-200 p-4">
          <p className="flex items-center gap-2 font-medium text-stone-900"><Icon name="upload" className="h-4 w-4 text-clay-600" /> Restore</p>
          <p className="mt-1 text-sm text-stone-500">
            Choose a backup file. You see what it holds before anything changes, and a backup of today&apos;s data is saved first.
          </p>
          <label className="btn-secondary mt-3 cursor-pointer">
            Choose backup file…
            <input
              type="file" accept="application/json,.json" className="sr-only"
              onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = '' }}
            />
          </label>
          {error && <p className="mt-2 text-sm font-medium text-red-700">{error}</p>}
          {done && <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-brand-700"><Icon name="check" className="h-4 w-4" /> {done}</p>}
        </div>
      </div>
      {chosen && (
        <RestoreModal
          backup={chosen}
          onClose={() => setChosen(null)}
          onRestored={(when) => { setChosen(null); setDone(`Restored the backup from ${when}. Changes are saving — keep the app open until the sync shows Saved.`) }}
        />
      )}
    </Section>
  )
}

/** YYYY-MM-DD in this device's time zone. */
const localDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function RestoreModal({ backup, onClose, onRestored }: { backup: BackupFile; onClose: () => void; onRestored: (when: string) => void }) {
  const { user } = useSession()
  const [typed, setTyped] = useState('')
  const plan = restorePlan(backup)
  const taken = new Date(backup.exportedAt)
  const when = Number.isNaN(taken.getTime())
    ? backup.exportedAt
    : `${formatDateLong(localDate(taken))}, ${taken.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`
  const ok = typed.trim().toUpperCase() === 'RESTORE'

  const restore = () => {
    if (!ok) return
    // The data as it is now, in case the restore was a mistake.
    downloadBackup(makeBackup(user.name), 'before-restore')
    restoreBackup(backup)
    onRestored(when)
  }

  return (
    <Modal
      title="Restore this backup?"
      size="lg"
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Cancel</button>
        <button onClick={restore} disabled={!ok} className="btn bg-red-600 text-white hover:bg-red-700 disabled:opacity-40">Restore backup</button>
      </>}
    >
      <div className="space-y-4">
        <p className="text-sm text-stone-600">
          Taken <strong>{when}</strong>{backup.exportedBy && <> by <strong>{backup.exportedBy}</strong></>}.
          Everything below goes back to how it was then, for everyone: records added since are removed, and records changed since go back.
        </p>
        <div className="max-h-64 overflow-y-auto rounded-xl border border-stone-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-stone-50 text-xs uppercase tracking-wider text-stone-500">
              <tr><th className="px-3 py-2 text-left">Records</th><th className="px-3 py-2 text-right">Now</th><th className="px-3 py-2 text-right">In backup</th></tr>
            </thead>
            <tbody>
              {plan.map((row) => (
                <tr key={row.key} className="border-t border-stone-100">
                  <td className="px-3 py-1.5 text-stone-700">{collectionLabel(row.key)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-stone-500">{row.now}</td>
                  <td className={`px-3 py-1.5 text-right tabular-nums ${row.backup !== row.now ? 'font-semibold text-amber-700' : 'text-stone-700'}`}>{row.backup}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          A backup of today&apos;s data downloads first, so this can be undone by restoring that file.
        </p>
        <Field label="Type RESTORE to confirm">
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="RESTORE" autoFocus />
        </Field>
      </div>
    </Modal>
  )
}
