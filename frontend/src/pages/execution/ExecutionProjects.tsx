import { Link } from 'react-router-dom'
import { useDb } from '../../state/useDb'
import { useSort } from '../../components/SortControl'
import { computeProgress } from '../../domain/progress'
import { daysBetween, formatDate, today } from '../../domain/format'
import { MEP_LABELS, MEP_SERVICES, type Project } from '../../domain/types'
import {
  PageHeader, Section, StatusBadge, SiteName, EmptyState, Badge, ProgressBar,
} from '../../components/ui'
import { isConfirmed } from '../../domain/projectInfo'

/** Site-oriented view of every project carrying the execution module. */
export function ExecutionProjects() {
  const db = useDb()
  const live = db.projects.filter((p) => isConfirmed(p) && p.services.execution && p.status !== 'Completed')
  const lastReport = (p: Project) => db.reports.filter((r) => r.projectId === p.id).reduce((m, r) => (r.date > m ? r.date : m), '')
  const { sort, control: sortControl } = useSort<Project>('execution-projects', [
    { key: 'name', label: 'Project', value: (p) => p.name },
    { key: 'site', label: 'Site', value: (p) => p.siteLocation },
    { key: 'due', label: 'Due date', value: (p) => p.expectedCompletion },
    { key: 'progress', label: 'Progress', value: (p) => computeProgress(p).execution?.overall, dir: 'desc' },
    { key: 'report', label: 'Last report', value: lastReport, dir: 'desc' },
    { key: 'issues', label: 'Open issues', value: (p) => db.issues.filter((i) => i.projectId === p.id && i.status === 'Open').length, dir: 'desc' },
  ])
  const projects = sort(live)

  return (
    <div>
      <PageHeader
        title="Execution Projects"
        subtitle="Live sites, their phases and today's reporting status."
      />

      {/* No quotation-approved filter: sites reach execution once their quotation is approved. */}
      <div className="mb-4 flex justify-end">{sortControl}</div>

      {projects.length === 0 ? (
        <Section><EmptyState title="No live execution projects." /></Section>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {projects.map((project) => {
            const progress = computeProgress(project)
            const foremen = db.siteAssignments
              .filter((a) => a.projectId === project.id)
              .map((a) => db.employees.find((e) => e.id === a.foremanId)?.name)
              .filter(Boolean)
            const todaysReport = db.reports.find(
              (r) => r.projectId === project.id && r.date === today(),
            )
            const openIssues = db.issues.filter(
              (i) => i.projectId === project.id && i.status === 'Open',
            )

            // Only the phases this project was sold with; the free maintenance month is not a site phase.
            const phases = (progress.execution?.phases ?? []).filter((phase) => phase.counted)
            const overall = progress.execution?.overall ?? 0
            const mepServices = MEP_SERVICES.filter((s) => project.execution.mep.services[s]).map((s) => MEP_LABELS[s])
            const daysLeft = daysBetween(today(), project.expectedCompletion)
            const last = lastReport(project)

            return (
              <article key={project.id} className="card flex flex-col overflow-hidden">
                <header className="flex items-start justify-between gap-3 px-5 pt-5">
                  <div className="min-w-0">
                    <Link
                      to={`/projects/${project.id}`}
                      className="block truncate text-base font-semibold text-stone-900 hover:text-brand-700"
                    >
                      {project.name}
                    </Link>
                    <p className="mt-0.5 truncate text-sm text-stone-500">
                      <SiteName name={project.siteLocation} /> · {project.code}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <StatusBadge status={project.status} />
                    {project.delayed && <Badge tone="red">Delayed</Badge>}
                  </div>
                </header>

                <div className="mt-4 flex items-end justify-between gap-3 px-5">
                  <div>
                    <p className="label">Overall</p>
                    <p className="font-display text-2xl font-bold tabular-nums text-stone-900">{overall}%</p>
                  </div>
                  {/* One phase needs no rows of its own: its name sits by the total. */}
                  {phases.length === 1 && (
                    <div className="text-right">
                      <Badge tone="stone">{phases[0].label}</Badge>
                      {phases[0].key === 'mep' && mepServices.length > 0 && <p className="mt-1 text-xs text-stone-500">{mepServices.join(', ')}</p>}
                    </div>
                  )}
                </div>
                <div className="mt-2 px-5"><ProgressBar value={overall} /></div>

                {phases.length > 1 && (
                  <ul className="mt-4 space-y-2.5 px-5">
                    {phases.map((phase) => (
                      <li key={phase.key}>
                        <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
                          <span className="min-w-0 truncate text-stone-600">
                            <span className="font-medium text-stone-700">{phase.label}</span>
                            {phase.key === 'mep' && mepServices.length > 0 && <span className="text-stone-400"> · {mepServices.join(', ')}</span>}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums text-stone-600">{phase.progress}%</span>
                        </div>
                        <ProgressBar value={phase.progress} size="sm" />
                      </li>
                    ))}
                  </ul>
                )}
                {phases.length === 0 && (
                  <p className="mt-4 px-5 text-sm text-amber-700">
                    No execution phase chosen. <Link to={`/projects/${project.id}`} className="font-semibold underline">Open the project</Link> to set its scope.
                  </p>
                )}
                {/* Keeps the footer at the bottom when cards in a row differ in height. */}
                <div className="mt-5" />
                <dl className="mt-auto grid grid-cols-2 gap-x-4 gap-y-3 border-t border-stone-100 bg-stone-50/60 px-5 py-4 text-sm">
                  <div className="min-w-0">
                    <dt className="label">Foreman</dt>
                    <dd className="mt-0.5 truncate text-stone-700">{foremen.join(', ') || <Link to={`/projects/${project.id}`} className="font-semibold text-amber-700 hover:text-amber-800">Assign</Link>}</dd>
                  </div>
                  <div>
                    <dt className="label">Due</dt>
                    <dd className="mt-0.5 tabular-nums text-stone-700">
                      {formatDate(project.expectedCompletion)}
                      <span className={`block text-xs ${daysLeft < 0 ? 'font-semibold text-red-600' : 'text-stone-400'}`}>
                        {daysLeft < 0 ? `${-daysLeft} days late` : daysLeft === 0 ? 'Today' : `in ${daysLeft} days`}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="label">Today's Report</dt>
                    <dd className="mt-0.5">
                      {todaysReport
                        ? <StatusBadge status={todaysReport.status} />
                        : <span className="text-stone-400">Not filed</span>}
                      {last && !todaysReport && <span className="block text-xs text-stone-400">Last {formatDate(last)}</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="label">Open Issues</dt>
                    <dd className="mt-0.5">
                      {openIssues.length ? <Badge tone="red">{openIssues.length}</Badge> : <span className="text-stone-400">None</span>}
                    </dd>
                  </div>
                </dl>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
