import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { addDays, formatDateLong, today } from '../../domain/format'
import { isConfirmed } from '../../domain/projectInfo'
import { foremanSites, type ForemanSite, type SiteState } from '../../domain/sites'
import type { Employee, ID } from '../../domain/types'
import { Avatar, EmptyState, PageHeader, Pills, Section, SiteName } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { SearchSelect } from '../../components/SearchSelect'
import { SiteTag } from '../../components/SiteTag'
import { WeekPicker, weekOf } from '../../components/WeekPicker'
import { projectOptions } from '../../components/pickerOptions'

type Filter = SiteState | 'All'

/** Daily Reports → Foremen & Sites: which sites each foreman sees, and reports on, in their app. */
export function ForemanSites() {
  const db = useDb()
  const { can } = usePermissions()
  const [filter, setFilter] = useState<Filter>('Live')
  const [week, setWeek] = useState(() => weekOf(today()))
  const days = Array.from({ length: 7 }, (_, i) => addDays(week.from, i))
  const canAllocate = can('Projects', 'edit') || can('Execution', 'edit') || can('Daily Reports', 'edit')

  const foremen = db.employees.filter((e) => e.role === 'foreman').sort((a, b) => a.name.localeCompare(b.name))
  const all = foremen.flatMap((f) => foremanSites(db.siteAssignments, db.projects, f.id))
  const unmanned = db.projects.filter((p) =>
    isConfirmed(p) && p.services.execution && p.status !== 'Completed' && !db.siteAssignments.some((a) => a.projectId === p.id))

  return (
    <div>
      <PageHeader
        title="Foremen & Sites"
        subtitle="Allocate sites to each foreman, then tap the days they are on each site, for this week or weeks ahead. On the day, the site is flagged Today and comes first under My Sites on their phone. A site is finished once its project is marked Completed."
      />

      {unmanned.length > 0 && (
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <p className="min-w-0">
            <strong className="font-semibold">Live with no foreman:</strong>{' '}
            {unmanned.map((p, i) => (
              <span key={p.id}>{i > 0 && ', '}<Link to={`/projects/${p.id}`} className="font-medium underline decoration-amber-300 hover:text-amber-950">{p.name}</Link></span>
            ))}
          </p>
        </div>
      )}

      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <WeekPicker week={week} onChange={setWeek} ahead />
        <Pills<Filter>
          active={filter}
          onChange={setFilter}
          options={[
            { key: 'Live', label: 'Live sites', count: all.filter((s) => s.state === 'Live').length },
            { key: 'Finished', label: 'Finished', count: all.filter((s) => s.state === 'Finished').length },
            { key: 'All', label: 'All', count: all.length },
          ]}
        />
      </div>

      {foremen.length === 0 ? (
        <Section><EmptyState title="No foremen yet." hint="Add them under Employees with the Foreman role." /></Section>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          {foremen.map((foreman) => <ForemanCard key={foreman.id} foreman={foreman} filter={filter} days={days} canAllocate={canAllocate} />)}
        </div>
      )}
    </div>
  )
}

function ForemanCard({ foreman, filter, days, canAllocate }: { foreman: Employee; filter: Filter; days: string[]; canAllocate: boolean }) {
  const db = useDb()
  const sites = foremanSites(db.siteAssignments, db.projects, foreman.id)
  const shown = sites.filter((s) => filter === 'All' || s.state === filter)
  const live = sites.filter((s) => s.state === 'Live').length
  const foremenOn = (projectId: ID) => db.siteAssignments.filter((a) => a.projectId === projectId).map((a) => a.foremanId)
  // Any site with work still to do, that they are not on yet.
  const open = db.projects.filter((p) =>
    isConfirmed(p) && p.status !== 'Completed' && (p.services.execution || p.services.amc) && !sites.some((s) => s.project.id === p.id))

  return (
    <div className="card min-w-0">
      <div className="flex items-center gap-3 border-b border-stone-100 px-4 py-3">
        <Avatar name={foreman.name} src={foreman.photo} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold text-stone-900">{foreman.name}</h2>
          <p className="text-xs text-stone-500">{live} live · {sites.length - live} finished</p>
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="px-4 py-5 text-sm text-stone-400">
          {filter === 'Finished' ? 'No finished sites.' : filter === 'Live' ? 'No live sites allocated.' : 'No sites allocated.'}
        </p>
      ) : (
        <ul className="divide-y divide-stone-100">
          {shown.map((site) => (
            <li key={site.project.id} className="px-4 py-3">
              <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <Link to={`/projects/${site.project.id}?tab=reports`} className="block truncate text-sm font-medium text-stone-900 hover:text-brand-700">{site.project.name}</Link>
                <p className="truncate text-xs text-stone-500"><span className="font-mono">{site.project.code}</span> · <SiteName name={site.project.siteLocation} /></p>
              </div>
              <SiteTag site={site} />
              {canAllocate && (site.amc ? (
                // Set by the AMC team, which puts it straight back: it is changed there.
                <span className="flex h-7 w-7 shrink-0 items-center justify-center text-stone-300" title="On this site's AMC team — change it on the AMC contract">
                  <Icon name="shield" className="h-4 w-4" />
                </span>
              ) : (
                <button
                  type="button" className="btn-icon h-7 w-7 shrink-0 hover:bg-red-50 hover:text-red-600"
                  onClick={() => api.projects.setForemen(site.project.id, foremenOn(site.project.id).filter((id) => id !== foreman.id))}
                  aria-label={`Take ${foreman.name} off ${site.project.name}`} title="Take off this site"
                >
                  <Icon name="x" className="h-4 w-4" />
                </button>
              ))}
              </div>
              {site.state === 'Live' && <DayStrip site={site} foreman={foreman} days={days} canAllocate={canAllocate} />}
            </li>
          ))}
        </ul>
      )}

      {canAllocate && open.length > 0 && (
        <div className="border-t border-stone-100 px-4 py-3">
          <SearchSelect
            size="sm" value=""
            onChange={(id) => id && api.projects.setForemen(id, [...foremenOn(id), foreman.id])}
            options={projectOptions(db, open)}
            placeholder="Allocate a site…" searchPlaceholder="Search sites"
            title={`Allocate a site to ${foreman.name}`} ariaLabel={`Allocate a site to ${foreman.name}`}
          />
        </div>
      )}
    </div>
  )
}

/** The week as seven buttons: tap a day to plan the foreman on this site, tap again to take it off. Days gone by only show. */
function DayStrip({ site, foreman, days, canAllocate }: { site: ForemanSite; foreman: Employee; days: string[]; canAllocate: boolean }) {
  return (
    <div className="mt-2.5 grid grid-cols-7 gap-1" role="group" aria-label={`Days ${foreman.name} is at ${site.project.name}`}>
      {days.map((day) => {
        const on = site.days.includes(day)
        const isToday = day === today()
        const past = day < today()
        return (
          <button
            key={day} type="button" aria-pressed={on} disabled={past || !canAllocate}
            onClick={() => api.projects.planForemanDay(foreman.id, site.project.id, day, !on)}
            aria-label={`${formatDateLong(day)}${isToday ? ', today' : ''}`}
            title={past ? 'This day has passed' : on ? 'Planned — tap to take off' : 'Tap to plan this day'}
            className={`rounded-lg border py-1 text-center leading-tight transition ${
              on ? 'border-brand-600 bg-brand-600 text-white' : 'border-stone-200 bg-white text-stone-600'
            } ${isToday ? 'ring-2 ring-amber-400 ring-offset-1' : ''} ${
              past ? 'opacity-45' : canAllocate ? (on ? 'hover:bg-brand-700' : 'hover:border-brand-400 hover:bg-brand-50') : ''
            }`}
          >
            <span className="block text-[11px] font-medium opacity-80">{new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })}</span>
            <span className="block text-sm font-semibold tabular-nums">{Number(day.slice(8))}</span>
          </button>
        )
      })}
    </div>
  )
}
