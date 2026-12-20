import { useMemo, useState } from 'react'
import { useSort } from '../../components/SortControl'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { formatCurrency, today } from '../../domain/format'
import { daysOfMonth, indexRegister, indexWorkerReports, registerKey, resolveDay, totalsFor } from '../../domain/attendance'
import { formatOt, overtimeRule } from '../../domain/overtime'
import { isBlankDraft } from '../../domain/workers'
import type { PersonKind, Worker } from '../../domain/types'
import {
  PageHeader, Section, Table, Badge, StatTile, Avatar, Pills, SearchInput, Toolbar, RowActions,
  ConfirmDialog, EmptyState, SiteName,
} from '../../components/ui'
import { ContactNumbers } from '../../components/ContactFields'
import { Icon } from '../../components/Icon'
import { WorkerFormModal } from './WorkerForm'

type Filter = 'active' | 'inactive' | 'all'

/** Site labour. Workers are recorded by foremen and have no login. */
export function ExecutionWorkers() {
  const db = useDb()
  const { can } = usePermissions()
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('active')
  const [skill, setSkill] = useState('')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Worker | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Worker | null>(null)

  const register = useMemo(() => indexRegister(db.attendance), [db.attendance])
  const workerReports = useMemo(() => indexWorkerReports(db.reports), [db.reports])
  const month = today().slice(0, 7)
  const monthDays = daysOfMonth(month).filter((d) => d <= today())

  const overtime = overtimeRule(db)
  const todayFor = (id: string) => resolveDay('worker', id, today(), register, workerReports, overtime)
  const monthTotals = (id: string, kind: PersonKind = 'worker') =>
    totalsFor(monthDays.map((date) => ({ date, day: resolveDay(kind, id, date, register, workerReports, overtime) })), db.settings.holidays)
  const siteName = (projectId: string) => db.projects.find((p) => p.id === projectId)?.siteLocation ?? ''

  const skills = [...new Set(db.workers.map((w) => w.skill))].sort()
  const q = query.trim().toLowerCase()
  const { sort, control: sortControl } = useSort<Worker>('workers', [
    { key: 'name', label: 'Name', value: (w) => w.name },
    { key: 'skill', label: 'Skill', value: (w) => w.skill },
    { key: 'wage', label: 'Day rate', value: (w) => w.dailyWage, dir: 'desc' },
    { key: 'joined', label: 'Joined', value: (w) => w.joinedOn, dir: 'desc' },
  ])
  const workers = sort(db.workers.filter((w) =>
    (filter === 'all' || (filter === 'active' ? w.active : !w.active))
    && (!skill || w.skill === skill)
    && (!q || [w.name, w.skill, w.phone].some((v) => (v ?? '').toLowerCase().includes(q)))))

  const active = db.workers.filter((w) => w.active)
  const onSiteToday = active.filter((w) => todayFor(w.id)?.status === 'Present' || todayFor(w.id)?.status === 'Half Day')
  const reportCount = (id: string) => db.reports.filter((r) => r.attendance.some((a) => a.workerId === id && a.present)).length

  // The Execution and AMC foremen run the crews. They are staff with a login, so they are
  // kept on Employees; they are listed here too, alongside the workers they lead.
  const foremen = db.employees
    .filter((e) => e.role === 'foreman')
    .sort((a, b) => (a.department ?? '').localeCompare(b.department ?? '') || a.name.localeCompare(b.name))
  const foremanToday = (id: string) => {
    const filed = db.reports.filter((r) => r.foremanId === id && r.date === today() && !isBlankDraft(r))
    if (filed.length) return { sites: filed.map((r) => r.projectId) }
    const marked = register.get(registerKey('employee', id, today()))
    return marked ? { status: marked.status } : undefined
  }
  const foremanSites = (id: string) => db.siteAssignments
    .filter((a) => a.foremanId === id)
    .map((a) => db.projects.find((p) => p.id === a.projectId))
    .filter((p) => p && p.status !== 'Completed')

  return (
    <div>
      <PageHeader
        title="Execution Workers"
        subtitle="The Execution and AMC foremen, and the site labour they lead. Workers do not log in — foremen record them on the daily report. Open a worker for their attendance, sites and work history."
        actions={can('Employees', 'create') && (
          <button onClick={() => setEditing('new')} className="btn-primary">
            <Icon name="plus" className="h-4 w-4" /> Add worker
          </button>
        )}
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Total Workers" value={db.workers.length} icon="hardhat" />
        <StatTile label="Active" value={active.length} tone="green" icon="check" />
        <StatTile label="On Site Today" value={onSiteToday.length} tone="amber" icon="pin" to="/employees/attendance" />
        <StatTile
          label="Daily Wage Bill" tone="clay" icon="rupee"
          value={formatCurrency(onSiteToday.reduce((s, w) => s + (w.dailyWage ?? 0), 0), true)}
          sub="for those on site today"
        />
      </div>

      <Toolbar>
        <Pills<Filter>
          active={filter}
          onChange={setFilter}
          options={[
            { key: 'active', label: 'Active', count: active.length },
            { key: 'inactive', label: 'Inactive', count: db.workers.length - active.length },
            { key: 'all', label: 'All', count: db.workers.length },
          ]}
        />
        <div className="flex flex-col gap-3 sm:flex-row">
          <select className="input sm:w-52" value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="Skill">
            <option value="">All skills</option>
            {skills.map((s) => <option key={s}>{s}</option>)}
          </select>
          <SearchInput value={query} onChange={setQuery} placeholder="Search workers…" className="sm:w-64" />
          {sortControl}
        </div>
      </Toolbar>

      {foremen.length > 0 && filter !== 'inactive' && !skill && (
        <Section title="Foremen" description={`${foremen.length} — Execution and AMC. Staff with a login: open one for their profile, attendance and pay.`} className="mb-6">
          <Table head={['Foreman', 'Team', 'Phone', 'Today', 'This Month', 'Sites', '']}>
            {foremen.filter((f) => !q || [f.name, f.phone, f.department].some((v) => (v ?? '').toLowerCase().includes(q))).map((f) => {
              const day = foremanToday(f.id)
              const sites = foremanSites(f.id)
              const t = monthTotals(f.id, 'employee')
              return (
                <tr key={f.id} className="row-hover">
                  <td className="td">
                    <Link to={`/employees/${f.id}`} className="flex items-center gap-2.5">
                      <Avatar name={f.name} size="sm" src={f.photo} />
                      <span className="font-medium text-stone-900 hover:text-brand-700">{f.name}</span>
                    </Link>
                  </td>
                  <td className="td"><Badge tone={f.department === 'AMC' ? 'violet' : 'blue'}>{f.department === 'AMC' ? 'AMC' : 'Execution'}</Badge></td>
                  <td className="td"><ContactNumbers phone={f.phone} whatsapp={f.whatsapp} /></td>
                  <td className="td">
                    {day?.sites
                      ? <Badge tone="green"><SiteName name={siteName(day.sites[0])} />{day.sites.length > 1 && ` +${day.sites.length - 1}`}</Badge>
                      : day?.status ? <Badge tone={day.status === 'Leave' ? 'violet' : day.status === 'Absent' ? 'red' : 'green'}>{day.status}</Badge>
                      : <span className="text-stone-400">—</span>}
                  </td>
                  <td className="td tabular-nums">
                    <span className="font-semibold text-stone-800">{t.days}</span>
                    <span className="text-stone-400"> days</span>
                    {t.ot > 0 && <span className="ml-1 text-xs text-sky-700">+{formatOt(t.ot)} OT</span>}
                  </td>
                  <td className="td text-sm text-stone-600">
                    {sites.length ? sites.map((p) => p!.name).join(', ') : <span className="text-stone-400">—</span>}
                  </td>
                  <td className="td">
                    <Link to={`/employees/${f.id}`} className="text-sm font-semibold text-brand-700">Open</Link>
                  </td>
                </tr>
              )
            })}
          </Table>
        </Section>
      )}

      <Section title={foremen.length > 0 ? 'Workers' : undefined}>
        {workers.length === 0 ? (
          <EmptyState title="No workers match these filters." icon="hardhat" />
        ) : (
          <Table head={['Worker', 'Skill', 'Phone', 'Today', 'This Month', 'Day Rate', 'Status', '']}>
            {workers.map((worker) => {
              const day = todayFor(worker.id)
              const t = monthTotals(worker.id)
              return (
                <tr key={worker.id} className="row-hover">
                  <td className="td">
                    <Link to={`/employees/workers/${worker.id}`} className="flex items-center gap-2.5">
                      <Avatar name={worker.name} size="sm" src={worker.photo} />
                      <span className="font-medium text-stone-900 hover:text-brand-700">{worker.name}</span>
                    </Link>
                  </td>
                  <td className="td">{worker.skill}</td>
                  <td className="td"><ContactNumbers phone={worker.phone} whatsapp={worker.whatsapp} /></td>
                  <td className="td">
                    {day?.projectIds.length
                      ? <Badge tone="green"><SiteName name={siteName(day.projectIds[0])} /></Badge>
                      : day ? <Badge tone={day.status === 'Leave' ? 'violet' : day.status === 'Absent' ? 'red' : 'green'}>{day.status}</Badge>
                      : <span className="text-stone-400">—</span>}
                  </td>
                  <td className="td tabular-nums">
                    <span className="font-semibold text-stone-800">{t.days}</span>
                    <span className="text-stone-400"> days</span>
                    {t.ot > 0 && <span className="ml-1 text-xs text-sky-700">+{formatOt(t.ot)} OT</span>}
                  </td>
                  <td className="td tabular-nums">{worker.dailyWage ? formatCurrency(worker.dailyWage) : '—'}</td>
                  <td className="td">
                    <Badge tone={worker.active ? 'green' : 'stone'}>{worker.active ? 'Active' : 'Inactive'}</Badge>
                  </td>
                  <td className="td">
                    <RowActions
                      onEdit={can('Employees', 'edit') ? () => setEditing(worker) : undefined}
                      onDelete={can('Employees', 'delete') ? () => setDeleting(worker) : undefined}
                    />
                  </td>
                </tr>
              )
            })}
          </Table>
        )}
      </Section>

      {editing && (
        <WorkerFormModal
          worker={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => editing === 'new' && navigate(`/employees/workers/${saved.id}`)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          onClose={() => setDeleting(null)}
          onConfirm={() => api.workers.remove(deleting.id)}
          message={reportCount(deleting.id) > 0
            ? <>{deleting.name} appears on {reportCount(deleting.id)} daily report(s). Deleting removes them from the list, but those reports will no longer show their name. To keep the history readable, edit them and untick <strong>Active</strong> instead.</>
            : <>This removes {deleting.name} from the worker list.</>}
        />
      )}
    </div>
  )
}
