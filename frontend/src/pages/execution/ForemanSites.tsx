import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { isConfirmed } from '../../domain/projectInfo'
import { foremanSites, type SiteState } from '../../domain/sites'
import type { Employee, ID } from '../../domain/types'
import { Avatar, EmptyState, PageHeader, Pills, Section, SiteName } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { SearchSelect } from '../../components/SearchSelect'
import { SiteTag } from '../../components/SiteTag'
import { projectOptions } from '../../components/pickerOptions'

type Filter = SiteState | 'All'

/** Daily Reports → Foremen & Sites: which sites each foreman sees, and reports on, in their app. */
export function ForemanSites() {
  const db = useDb()
  const { can } = usePermissions()
  const [filter, setFilter] = useState<Filter>('Live')
  const canAllocate = can('Projects', 'edit') || can('Execution', 'edit') || can('Daily Reports', 'edit')

  const foremen = db.employees.filter((e) => e.role === 'foreman').sort((a, b) => a.name.localeCompare(b.name))
  const all = foremen.flatMap((f) => foremanSites(db.siteAssignments, db.projects, f.id))
  const unmanned = db.projects.filter((p) =>
    isConfirmed(p) && p.services.execution && p.status !== 'Completed' && !db.siteAssignments.some((a) => a.projectId === p.id))

  return (
    <div>
      <PageHeader
        title="Foremen & Sites"
        subtitle="Allocate sites to each foreman. They see them under My Sites on their phone, tagged Live or Finished, and file the daily report there. A site is finished once its project is marked Completed."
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

      <div className="mb-4">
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
          {foremen.map((foreman) => <ForemanCard key={foreman.id} foreman={foreman} filter={filter} canAllocate={canAllocate} />)}
        </div>
      )}
    </div>
  )
}

function ForemanCard({ foreman, filter, canAllocate }: { foreman: Employee; filter: Filter; canAllocate: boolean }) {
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
            <li key={site.project.id} className="flex items-center gap-3 px-4 py-2.5">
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
