import { useState } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { usePermissions } from '../../state/permissions'
import { commercialDocs } from '../../domain/commercial'
import { CommercialTab } from '../quotations/CommercialTab'
import { useQuoteAccess } from '../quotations/access'
import { MapPicker } from '../../components/MapPicker'
import { PhotoGallery } from '../gallery/Gallery'
import { AmcContractCard } from '../amc/AmcContractCard'
import { AmcContractModal } from '../amc/AmcContractForm'
import { can as roleCan } from '../../domain/roles'
import { ProjectChat } from '../../components/ProjectChat'
import { unreadRemarks } from '../../domain/chat'
import { computeProgress, projectType } from '../../domain/progress'
import { formatCurrency, formatDate, today } from '../../domain/format'
import { DESIGN_PHASES, MEP_LABELS, MEP_SERVICES, PHASE_LABELS, TASK_STATUS_LABELS, type PhaseKey, type Task, type TaskStatus } from '../../domain/types'
import { clientDocProgress } from '../../domain/clientDocs'
import { formatArea } from '../../domain/projectInfo'
import { partyOf } from '../../domain/party'
import {
  PageHeader, Section, StatusBadge, SiteName, Table, EmptyState, Badge, ProgressBar, Tabs, RowActions, Pills, Modal,
} from '../../components/ui'
import { ProjectEditModal } from './ProjectEditModal'
import { PositioningBadge } from './ProjectScope'
import { ClientDocumentsTab } from './ClientDocuments'
import { ClientBriefTab } from './ClientBriefTab'
import { briefFor } from '../../domain/clientBrief'
import { ProjectHistory } from './ProjectHistory'
import { TASK_STATUSES, TaskDoneModal, TaskDrawer, TaskFormModal, TaskReassignModal, taskProgress } from '../tasks/TaskForm'
import { ProgressCell, ProjectProgressPanel } from '../../components/ProjectProgress'
import { RepeaterView } from '../../components/RepeaterList'
import { Icon } from '../../components/Icon'
import { PeoplePicker } from '../../components/PeoplePicker'
import { PaymentSchedule, WorkflowTab } from './WorkflowTab'
import { designReceived, nextStep, workflowFor } from '../../domain/workflow'
import { contractValue } from '../../domain/money'
import { useMoney } from '../../state/money'

type Tab = 'overview' | 'workflow' | 'remarks' | 'phases' | 'tasks' | 'documents' | 'brief' | 'reports' | 'commercial' | 'accounts' | 'maintenance' | 'history'

export function ProjectDetail() {
  const { projectId = '' } = useParams()
  const db = useDb()
  const { user, roleKey } = useSession()
  const { can } = usePermissions()
  const quoteAccess = useQuoteAccess()
  const [pinning, setPinning] = useState(false)
  const [startingAmc, setStartingAmc] = useState(false)
  // A bell notice opens a tab directly (/projects/p1?tab=tasks), also when this project is already open.
  const [searchParams] = useSearchParams()
  const location = useLocation()
  // Site Photos live inside Daily Reports; an old ?tab=photos link still lands on them.
  const rawTab = searchParams.get('tab')
  const linkedTab = (rawTab === 'photos' ? 'reports' : rawTab) as Tab | null
  const [tab, setTab] = useState<Tab>(linkedTab ?? 'overview')
  const [reportView, setReportView] = useState<'reports' | 'photos'>(rawTab === 'photos' ? 'photos' : 'reports')
  const [arrival, setArrival] = useState(location.key)
  if (arrival !== location.key) {
    setArrival(location.key)
    if (linkedTab) setTab(linkedTab)
    if (rawTab === 'photos') setReportView('photos')
  }
  const [editingDetails, setEditingDetails] = useState(false)
  const [editingTask, setEditingTask] = useState<Task | 'new' | null>(null)
  const [finishing, setFinishing] = useState<Task | null>(null)
  const [reassigning, setReassigning] = useState<Task | null>(null)
  const [viewingTask, setViewingTask] = useState<Task | null>(null)

  const { levelFor } = useMoney()
  const project = db.projects.find((p) => p.id === projectId)
  if (!project) {
    return <EmptyState title="Project not found." hint="It may have been removed." />
  }

  // An enquiry not yet won has no client: its lead stands in.
  const client = partyOf(db, project)
  const lead = project.leadId ? db.leads.find((l) => l.id === project.leadId) : undefined
  const manager = db.employees.find((e) => e.id === project.projectManagerId)
  const progress = computeProgress(project)
  const tasks = db.tasks.filter((t) => t.projectId === project.id)
  const reports = db.reports.filter((r) => r.projectId === project.id)
  const allRequests = db.paymentRequests.filter((r) => r.projectId === project.id)
  const payments = db.payments.filter((p) => p.projectId === project.id)
  const maintenance = db.maintenance.filter((m) => m.projectId === project.id)
  const received = payments.reduce((sum, p) => sum + p.amount, 0)

  const editable = can('Projects', 'edit')
  const canAssignForemen = editable || can('Execution', 'edit')
  const siteForemen = db.siteAssignments.filter((a) => a.projectId === project.id).map((a) => a.foremanId)
  const phaseRows: { key: PhaseKey; label: string; progress: number; group: string }[] = [
    ...(progress.design?.phases.map((p) => ({ ...p, group: 'Design' })) ?? []),
    ...(progress.execution?.phases.map((p) => ({ ...p, group: 'Execution' })) ?? []),
  ]

  // The execution quotation is hidden from those without Accounts or Execution access.
  const docs = commercialDocs(project.services).filter(quoteAccess.canSee)
  const unread = unreadRemarks(db.projectMessages, db.chatReads, user.id, project.id)
  const photoCount = reports.reduce((s, r) => s + r.photos.length, 0)
  // BOQ is design's to tick, the quotation accounts' or execution's; project editors can do either.
  const canTick = (doc: string) => editable || (doc !== 'Quotation' ? can('Design', 'edit') || can('Accounts', 'edit') : can('Accounts', 'edit') || can('Execution', 'edit'))
  const canEditDocs = editable || can('Design', 'edit') || can('Execution', 'edit')
  const docProgress = clientDocProgress(project)
  const brief = briefFor(db.clientBriefs, project.id)
  const canEditTask = (t: Task) => can('Tasks', 'edit') || t.assigneeId === user.id
  const steps = workflowFor(project)
  // Budget, values and payments are Accounts' business. Those given design accounts see them on
  // design projects: only the design side when the project carries more than design.
  const money = levelFor(project)
  const canSeeMoney = money === 'all'
  const designOnly = money === 'design'
  const contract = contractValue(project, money)
  const requests = designOnly ? allRequests.filter((r) => (DESIGN_PHASES as readonly PhaseKey[]).includes(r.phase as PhaseKey)) : allRequests
  const collected = designOnly ? designReceived(project, db.settings, received) : received
  const next = nextStep(project)

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'overview', label: 'Overview' },
    ...(steps.length ? [{ key: 'workflow' as Tab, label: 'Workflow', count: steps.filter((s) => project.workflow?.[s.key]?.done).length }] : []),
    { key: 'remarks', label: 'Remarks', count: unread || undefined },
    { key: 'phases', label: 'Phases', count: phaseRows.length },
    { key: 'tasks', label: 'Tasks', count: tasks.length },
    { key: 'documents', label: 'Client Documents', count: docProgress.received },
    { key: 'brief', label: 'Client Checklist' },
    ...(project.services.execution
      ? [
          { key: 'reports' as Tab, label: 'Daily Reports', count: reports.length },
        ]
      : []),
    ...(docs.length ? [{ key: 'commercial' as Tab, label: docs.join(' & '), count: db.quotations.filter((q) => q.projectId === project.id && docs.includes(q.kind)).length }] : []),
    ...(money !== 'none' ? [{ key: 'accounts' as Tab, label: 'Accounts' }] : []),
    ...(maintenance.length || project.services.amc ? [{ key: 'maintenance' as Tab, label: 'AMC', count: maintenance.length || undefined }] : []),
    { key: 'history', label: 'History' },
  ]

  return (
    <div>
      <PageHeader
        title={project.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="rounded-md bg-stone-100 px-1.5 py-0.5 font-mono text-xs font-semibold tracking-wide text-stone-700">{project.code}</span>
            <span className="text-stone-300">·</span>
            {client?.id ? <Link to={`/crm/clients/${client.id}`} className="hover:text-brand-700">{client.name}</Link>
              : client ? <Link to={`/crm/leads?open=${client.leadId}`} className="hover:text-brand-700">{client.name} (lead)</Link> : <span>—</span>}
            <span className="text-stone-300">·</span>
            <span><SiteName name={project.siteLocation} /></span>
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            {project.category && <Badge tone="blue">{project.category}</Badge>}
            <PositioningBadge value={project.positioning} />
            <Badge tone="stone">{projectType(project)}</Badge>
            <StatusBadge status={project.status} />
            {project.delayed && project.status !== 'Completed' && <Badge tone="red">Delayed</Badge>}
          </div>
        }
      />

      {project.enquiry && (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Icon name="alert" className="h-5 w-5 shrink-0 text-amber-600" />
          <p className="min-w-0 flex-1">
            <strong>Enquiry, not confirmed yet.</strong> Opened from {lead ? <>the lead <strong>{lead.name}</strong></> : 'a lead'} for its {project.services.design ? 'scope' : 'quotation'}.
            It stays out of Projects, the dashboards and the reports until the lead is won — mark the lead Won, or the client accepts the {project.services.design ? 'scope' : 'quotation'}.
          </p>
          {lead && <Link to={`/crm/leads?open=${lead.id}`} className="btn-secondary py-1.5 text-xs">Open lead</Link>}
        </div>
      )}

      <Tabs<Tab> tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'overview' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Section
            title="Project Information"
            className="lg:col-span-2"
            actions={editable && (
              <button onClick={() => setEditingDetails(true)} className="btn-secondary py-1.5">
                <Icon name="edit" className="h-4 w-4" /> Edit project
              </button>
            )}
          >
            <dl className="grid gap-x-8 gap-y-4 px-5 py-5 sm:grid-cols-2">
              {[
                ['Project Code', <span key="code" className="font-mono tracking-wide">{project.code}</span>],
                ['Project Type', project.category ?? <span key="t" className="text-stone-400">Not set</span>],
                ['Positioning', project.positioning ?? <span key="pos" className="text-stone-400">Not set</span>],
                ['Client', client?.id
                  ? <Link key="c" to={`/crm/clients/${client.id}`} className="text-brand-700 hover:text-brand-800">{client.name}</Link>
                  : client ? <Link key="c" to={`/crm/leads?open=${client.leadId}`} className="text-brand-700 hover:text-brand-800">{client.name} <span className="text-stone-400">(lead)</span></Link> : '—'],
                ['Site Location', <SiteName key="s" name={project.siteLocation} />],
                ['Project Manager', manager?.name ?? '—'],
                ['Services', projectType(project)],
                ['Site Area', formatArea(project) || <span key="a" className="text-stone-400">Not recorded</span>],
                ['Client Documents', (
                  <button key="docs" onClick={() => setTab('documents')} className="text-left hover:text-brand-700">
                    {docProgress.received} of {docProgress.applicable} received
                    {docProgress.pending > 0 && <span className="ml-1.5"><Badge tone="amber">{docProgress.pending} pending</Badge></span>}
                  </button>
                )],
                ['Client Checklist', (
                  <button key="brief" onClick={() => setTab('brief')} className="text-left hover:text-brand-700">
                    {brief
                      ? <>Received {formatDate(brief.submittedAt.slice(0, 10))}</>
                      : project.briefToken ? <Badge tone="amber">Waiting for client</Badge> : <span className="text-stone-400">Not sent yet</span>}
                  </button>
                )],
                ['Start Date', formatDate(project.startDate)],
                ['Expected Completion', formatDate(project.expectedCompletion)],
                ...(canSeeMoney
                  ? [
                      ['Project Value', formatCurrency(project.value)],
                      ['Received', formatCurrency(received)],
                      ['Client Budget', project.budget ? formatCurrency(project.budget) : <span key="b" className="text-stone-400">Not recorded</span>],
                    ]
                  : designOnly
                    ? [['Design Contract Value', contract ? formatCurrency(contract) : <span key="dv" className="text-stone-400">Not set</span>]]
                    : []),
                ['Proposed Fee Basis', project.feeBasis ?? <span key="f" className="text-stone-400">Not set</span>],
                ['Next Action', project.nextAction ?? <span key="n" className="text-stone-400">Not set</span>],
                ...(project.services.design
                  ? [['Site Visit Before Proposal', project.siteVisitRequired ? <Badge key="v" tone="amber">Required</Badge> : 'Not required']]
                  : []),
              ].map(([label, value], i) => (
                <div key={i}>
                  <dt className="label">{label}</dt>
                  <dd className="mt-1 text-sm font-medium text-stone-800">{value}</dd>
                </div>
              ))}
            </dl>

            {project.requirement && (
              <div className="border-t border-stone-200 px-5 py-5">
                <p className="label mb-1">Preliminary Requirement</p>
                <p className="whitespace-pre-line text-sm text-stone-800">{project.requirement}</p>
              </div>
            )}

            <div className="border-t border-stone-200 px-5 py-5">
              <p className="label mb-2">Services</p>
              <div className="flex flex-wrap gap-2">
                {project.services.design && <Badge tone="green">Design</Badge>}
                {project.services.execution && <Badge tone="green">Execution</Badge>}
                {project.services.amc && <Badge tone="clay">AMC</Badge>}
                {project.execution.mep.enabled &&
                  MEP_SERVICES.filter((s) => project.execution.mep.services[s]).map((s) => (
                    <Badge key={s} tone="blue">MEP · {MEP_LABELS[s]}</Badge>
                  ))}
              </div>
            </div>
          </Section>

          {/* On a phone the column's cards join the page's grid, so Progress can lead the page. */}
          <div className="contents lg:block lg:space-y-6">
            {steps.length > 0 && (
              <Section title="Workflow">
                {/* The whole card opens the Workflow tab, where steps are marked done. */}
                <button type="button" onClick={() => setTab('workflow')} className="group block w-full px-5 py-4 text-left transition hover:bg-stone-50">
                  {next ? (
                    <>
                      <p className="label">Next step</p>
                      <p className="mt-1 text-sm font-medium text-stone-900">{next.label}</p>
                    </>
                  ) : (
                    <p className="flex items-center gap-1.5 text-sm font-medium text-brand-700"><Icon name="check" className="h-4 w-4" /> Every hand-off done</p>
                  )}
                  <div className="mt-3"><ProgressBar value={(steps.filter((s) => project.workflow?.[s.key]?.done).length / steps.length) * 100} size="sm" tone={next ? 'amber' : 'green'} /></div>
                  <p className="mt-2 flex items-center justify-between text-xs text-stone-500">
                    <span>{steps.filter((s) => project.workflow?.[s.key]?.done).length} of {steps.length} steps done</span>
                    <span className="inline-flex items-center gap-0.5 font-semibold text-brand-700 group-hover:text-brand-800">
                      {next ? 'Open workflow' : 'View workflow'} <Icon name="chevron" className="h-3.5 w-3.5" />
                    </span>
                  </p>
                </button>
              </Section>
            )}
            <Section title="Progress" className="order-first lg:order-none">
              <div className="px-5 py-5">
                <ProjectProgressPanel project={project} />
              </div>
            </Section>
            <Section
              title="Site on the Map"
              actions={editable && (
                <button onClick={() => setPinning(true)} className="text-xs font-semibold text-brand-700">
                  {project.siteCoords ? 'Move pin' : 'Pin the site'}
                </button>
              )}
            >
              <div className="p-4">
                {project.siteCoords ? (
                  <MapPicker key={`${project.siteCoords.lat},${project.siteCoords.lng}`} value={project.siteCoords} height={170} />
                ) : (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-stone-300 px-4 py-6 text-center">
                    <Icon name="map" className="h-6 w-6 text-stone-300" />
                    <p className="text-sm text-stone-500">Not pinned on the map yet.</p>
                    {editable && (
                      <button onClick={() => setPinning(true)} className="btn-secondary py-1.5 text-xs">
                        <Icon name="pin" className="h-3.5 w-3.5" /> Pin the site
                      </button>
                    )}
                  </div>
                )}
              </div>
            </Section>
          </div>

          {project.services.execution && (
            <Section
              title="Site Foremen"
              description="Foremen on this site see it under My Sites on their phone, and file its daily work report."
              className="lg:col-span-3"
            >
              <div className="px-5 py-4">
                {canAssignForemen ? (
                  <PeoplePicker
                    value={siteForemen}
                    onChange={(ids) => api.projects.setForemen(project.id, ids)}
                    people={db.employees.filter((e) => e.role === 'foreman')}
                    placeholder="Add a foreman to this site…"
                    title="Add a foreman"
                  />
                ) : siteForemen.length ? (
                  <p className="text-sm text-stone-700">{siteForemen.map((id) => db.employees.find((e) => e.id === id)?.name).join(', ')}</p>
                ) : null}
                {siteForemen.length === 0 && (
                  <p className="mt-2 flex items-center gap-1.5 text-sm text-amber-700">
                    <Icon name="alert" className="h-4 w-4" /> No foreman yet — nobody can file a daily report for this site.
                  </p>
                )}
              </div>
            </Section>
          )}

        </div>
      )}

      {tab === 'workflow' && <WorkflowTab project={project} />}

      {tab === 'remarks' && <ProjectChat projectId={project.id} />}

      {tab === 'commercial' && docs.length > 0 && <CommercialTab project={project} canTick={canTick} />}

      {tab === 'phases' && (
        <Section
          title="Phase Progress"
          description={editable ? 'Use the pencil beside a phase to update what is complete on the ground.' : undefined}
        >
          <Table head={['Phase', 'Module', 'Progress']}>
            {phaseRows.map((row) => (
              <tr key={row.key} className="row-hover">
                <td className="td font-medium text-stone-900">
                  {row.label}
                  {row.key === 'maintenance' && (
                    <span className="ml-2 text-xs font-normal text-stone-400">not counted</span>
                  )}
                </td>
                <td className="td"><Badge tone="stone">{row.group}</Badge></td>
                <td className="td">
                  <ProgressCell
                    value={row.progress}
                    label={row.label}
                    onChange={editable ? (v) => api.projects.setPhaseProgress(project.id, row.key, v, user.id) : undefined}
                  />
                </td>
              </tr>
            ))}
          </Table>
        </Section>
      )}

      {tab === 'tasks' && (
        <Section
          title="Tasks"
          description="Reassigning a task or marking it done with a note is kept in the project's History."
          actions={can('Tasks', 'create') && (
            <button onClick={() => setEditingTask('new')} className="btn-primary py-1.5"><Icon name="plus" className="h-4 w-4" /> New task</button>
          )}
        >
          {tasks.length === 0 ? (
            <EmptyState title="No tasks on this project yet." />
          ) : (
            <Table head={['Task', 'Phase', 'Assignee', 'Due', 'Priority', 'Status', '']}>
              {[...tasks].sort((a, b) => (a.status === 'Done' ? 1 : 0) - (b.status === 'Done' ? 1 : 0) || a.dueDate.localeCompare(b.dueDate)).map((task) => {
                const overdue = task.status !== 'Done' && task.dueDate < today()
                return (
                  <tr key={task.id} className="row-hover">
                    <td className="td">
                      <button onClick={() => setViewingTask(task)} className="text-left">
                        <span className={`font-medium ${task.status === 'Done' ? 'text-stone-400 line-through' : 'text-stone-900'} hover:text-brand-700`}>{task.title}</span>
                      </button>
                      {task.fromReportId && (
                        <span className="ml-2 text-xs font-normal text-stone-400">from daily report</span>
                      )}
                      {task.status === 'Done' && task.doneNote && (
                        <span className="mt-1 flex items-start gap-1 text-xs text-stone-500">
                          <Icon name="check" className="mt-px h-3 w-3 shrink-0 text-brand-600" /> {task.doneNote}
                        </span>
                      )}
                      {task.status !== 'Done' && taskProgress(task) > 0 && (
                        <span className="mt-1.5 flex w-40 items-center gap-2">
                          <span className="min-w-0 flex-1"><ProgressBar value={taskProgress(task)} size="sm" /></span>
                          <span className="text-[11px] font-semibold tabular-nums text-stone-500">{taskProgress(task)}%</span>
                        </span>
                      )}
                    </td>
                    <td className="td">{task.phase ? PHASE_LABELS[task.phase] : '—'}</td>
                    <td className="td">{db.employees.find((e) => e.id === task.assigneeId)?.name ?? '—'}</td>
                    <td className={`td whitespace-nowrap tabular-nums ${overdue ? 'font-semibold text-red-700' : ''}`}>{formatDate(task.dueDate)}</td>
                    <td className="td">{task.priority}</td>
                    <td className="td">
                      <select
                        value={task.status}
                        disabled={!canEditTask(task)}
                        onChange={(e) => {
                          const status = e.target.value as TaskStatus
                          if (status === 'Done') setFinishing(task)
                          else api.tasks.setStatus(task.id, status, user.id)
                        }}
                        className="input w-40 py-1 text-xs"
                        aria-label={`Status for ${task.title}`}
                      >
                        {TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_STATUS_LABELS[s]}</option>)}
                      </select>
                    </td>
                    <td className="td">
                      <RowActions
                        extra={canEditTask(task) && task.status !== 'Done' && (
                          <button type="button" onClick={() => setReassigning(task)} className="btn-icon" title="Reassign" aria-label={`Reassign ${task.title}`}>
                            <Icon name="repeat" className="h-4 w-4" />
                          </button>
                        )}
                        onEdit={canEditTask(task) ? () => setEditingTask(task) : undefined}
                      />
                    </td>
                  </tr>
                )
              })}
            </Table>
          )}
        </Section>
      )}

      {tab === 'documents' && <ClientDocumentsTab project={project} canEdit={canEditDocs} />}

      {tab === 'brief' && <ClientBriefTab project={project} canManage={canEditDocs} />}

      {tab === 'history' && <ProjectHistory projectId={project.id} />}

      {tab === 'reports' && (
        <div className="mb-4">
          <Pills
            options={[
              { key: 'reports' as const, label: 'Reports', count: reports.length },
              { key: 'photos' as const, label: 'Site Photos', count: photoCount },
            ]}
            active={reportView}
            onChange={setReportView}
          />
        </div>
      )}

      {tab === 'reports' && reportView === 'photos' && <PhotoGallery projectId={project.id} />}

      {tab === 'reports' && reportView === 'reports' && (
        <Section title="Daily Work Reports">
          {reports.length === 0 ? (
            <EmptyState title="No daily reports filed on this site yet." />
          ) : (
            <ul className="divide-y divide-stone-100">
              {[...reports].sort((a, b) => b.date.localeCompare(a.date)).map((report) => (
                <li key={report.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="font-medium tabular-nums text-stone-900">{formatDate(report.date)}</span>
                      <span className="text-sm text-stone-500">
                        {db.employees.find((e) => e.id === report.foremanId)?.name}
                      </span>
                      <span className="text-sm text-stone-400">
                        {report.attendance.filter((a) => a.present).length} workers
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={report.status} />
                      <Link to={`/daily-reports/${report.id}`} className="text-sm font-semibold text-brand-700">
                        Open
                      </Link>
                    </div>
                  </div>
                  <div className="mt-2 pl-1">
                    <RepeaterView values={report.workDone} empty="No work recorded" />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {tab === 'accounts' && money !== 'none' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <Section title="Financial Summary" description={designOnly ? 'The design side of this project.' : undefined}>
            <dl className="space-y-3 px-5 py-5">
              {[
                [designOnly ? 'Design Contract Value' : 'Project Value', contract === undefined ? 'Not set' : formatCurrency(contract)],
                ['Received', formatCurrency(collected)],
                ['Outstanding', contract === undefined ? '—' : formatCurrency(contract - collected)],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between">
                  <dt className="text-sm text-stone-500">{label}</dt>
                  <dd className="text-sm font-semibold tabular-nums text-stone-900">{value}</dd>
                </div>
              ))}
              <div className="pt-2">
                <ProgressBar value={contract ? (collected / contract) * 100 : 0} />
              </div>
            </dl>
          </Section>

          <Section title="Payment Requests" className="lg:col-span-2">
            {requests.length === 0 ? (
              <EmptyState title="No payment requests raised." />
            ) : (
              <Table head={['Phase', 'Amount', 'Requested', 'Status']}>
                {requests.map((request) => (
                  <tr key={request.id} className="row-hover">
                    <td className="td font-medium text-stone-900">{request.phase ?? '—'}</td>
                    <td className="td tabular-nums">{formatCurrency(request.amount)}</td>
                    <td className="td tabular-nums">{formatDate(request.date)}</td>
                    <td className="td"><StatusBadge status={request.status} /></td>
                  </tr>
                ))}
              </Table>
            )}
          </Section>

          {(project.services.design || project.services.execution) && (
            <PaymentSchedule
              project={project} received={received} designOnly={designOnly} canEdit={can('Accounts', 'edit')}
              canRecord={can('Accounts', 'create')} canRemove={can('Accounts', 'delete')}
            />
          )}
        </div>
      )}

      {tab === 'maintenance' && (
        <div className="space-y-6">
          {!maintenance.some((m) => m.type === 'AMC') && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-clay-300 bg-clay-50/50 px-5 py-4">
              <p className="text-sm text-clay-900">
                {project.services.amc ? 'AMC is sold on this project but no contract has been set up yet.' : 'No Annual Maintenance Contract on this project yet.'}
              </p>
              {roleCan.manageAmc(roleKey) && (
                <button onClick={() => setStartingAmc(true)} className="btn-primary"><Icon name="plus" className="h-4 w-4" /> Start AMC</button>
              )}
            </div>
          )}
          {maintenance.map((record) => (
            <AmcContractCard key={record.id} record={record} canManage={roleCan.manageAmc(roleKey)} showProject={false} />
          ))}
          {startingAmc && <AmcContractModal projectId={project.id} onClose={() => setStartingAmc(false)} />}
        </div>
      )}

      {pinning && (
        <Modal
          title="Pin the site on the map"
          size="lg"
          onClose={() => setPinning(false)}
          footer={<button onClick={() => setPinning(false)} className="btn-primary">Done</button>}
        >
          <MapPicker
            value={project.siteCoords}
            onChange={(siteCoords) => api.projects.update(project.id, { siteCoords })}
            initialQuery={project.siteLocation}
            height={340}
          />
        </Modal>
      )}
      {editingDetails && <ProjectEditModal project={project} onClose={() => setEditingDetails(false)} />}
      {editingTask && (
        <TaskFormModal
          task={editingTask === 'new' ? undefined : editingTask}
          defaults={{ projectId: project.id }}
          onClose={() => setEditingTask(null)}
        />
      )}
      {finishing && <TaskDoneModal task={finishing} onClose={() => setFinishing(null)} />}
      {reassigning && <TaskReassignModal task={reassigning} onClose={() => setReassigning(null)} />}
      {viewingTask && <TaskDrawer taskId={viewingTask.id} canEdit={canEditTask(viewingTask)} onClose={() => setViewingTask(null)} />}

      <Link to="/projects" className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-stone-500 hover:text-stone-800">
        <Icon name="back" className="h-4 w-4" /> All projects
      </Link>
    </div>
  )
}
