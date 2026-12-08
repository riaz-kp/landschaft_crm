import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { addDays, formatDate, formatDateLong, formatTime, today } from '../../domain/format'
import { PERIOD_LABELS, describeRange, inRange, rangeOf, type PeriodKey } from '../../domain/period'
import { isOffDay } from '../../domain/attendance'
import { TASK_STATUS_LABELS, type Comment, type Task, type TaskStatus } from '../../domain/types'
import { PageHeader, Section, StatTile, Table, EmptyState, Avatar, SearchInput } from '../../components/ui'
import { PieChart, SLICE_COLOURS } from '../../components/PieChart'

const PERIODS: PeriodKey[] = ['today', 'week', 'month', 'lastMonth', 'quarter', 'all', 'custom']
const STATUS_COLOUR: Record<TaskStatus, string> = { 'To Do': '#a8a29e', 'In Progress': '#2563eb', Review: '#d97706', Done: '#3f7a4f' }

/** Working days in a range: not Sundays or holidays, and not after today. */
function workingDays(from: string, to: string, holidays: string[]): number {
  let n = 0
  const end = to > today() ? today() : to
  for (let d = from; d <= end; d = addDays(d, 1)) if (!isOffDay(d, holidays)) n += 1
  return n
}

/**
 * The task panel's daily notes, gathered across tasks: who wrote what, on
 * which task, when — filtered by person, project and dates — with how much
 * each person posts (engagement) and finishes (productivity).
 */
export function TaskReports() {
  const db = useDb()
  const { user, roleKey } = useSession()

  // The CEO's office sees everyone; a lead sees their own department, as on Team Tasks.
  const everyone = ['super_admin', 'ceo'].includes(roleKey)
  const department = db.employees.find((e) => e.id === user.id)?.department
  const people = db.employees
    .filter((e) => e.role !== 'super_admin' && e.role !== 'foreman' && (everyone || e.department === department))
    .sort((a, b) => a.name.localeCompare(b.name))
  const teamIds = new Set(people.map((p) => p.id))

  const [period, setPeriod] = useState<PeriodKey>('week')
  const [custom, setCustom] = useState({ from: addDays(today(), -6), to: today() })
  const [personId, setPersonId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [query, setQuery] = useState('')
  const range = rangeOf(period, custom)

  const taskById = useMemo(() => new Map(db.tasks.map((t) => [t.id, t])), [db.tasks])
  const name = (id: string) => db.employees.find((e) => e.id === id)?.name ?? 'Someone'
  const projectName = (id: string) => db.projects.find((p) => p.id === id)?.name ?? '—'

  // Tasks in view: the team's, on the chosen project, assigned to the chosen person.
  const tasks = db.tasks.filter((t) => teamIds.has(t.assigneeId) && (!projectId || t.projectId === projectId) && (!personId || t.assigneeId === personId))

  // Daily notes in view: on those tasks (or written by the chosen person), in the dates, matching the search.
  const q = query.trim().toLowerCase()
  const notes = db.comments
    .filter((c): c is Comment => c.subject === 'task')
    .filter((c) => {
      const task = taskById.get(c.subjectId)
      if (!task || (!teamIds.has(c.authorId) && !teamIds.has(task.assigneeId))) return false
      if (projectId && task.projectId !== projectId) return false
      if (personId && c.authorId !== personId && task.assigneeId !== personId) return false
      if (!inRange(c.at, range)) return false
      return !q || [c.text, task.title, projectName(task.projectId), name(c.authorId)].some((v) => v.toLowerCase().includes(q))
    })
    .sort((a, b) => b.at.localeCompare(a.at))

  const completed = tasks.filter((t) => t.status === 'Done' && t.doneOn && inRange(t.doneOn, range))
  const overdue = tasks.filter((t) => t.status !== 'Done' && t.dueDate < today())
  const days = range ? workingDays(range.from, range.to, db.settings.holidays) : 0

  // Per person: what they post and what they finish.
  const rows = people
    .filter((p) => !personId || p.id === personId)
    .map((p) => {
      const mine = tasks.filter((t) => t.assigneeId === p.id)
      const done = completed.filter((t) => t.assigneeId === p.id)
      const onTime = done.filter((t) => !t.dueDate || (t.doneOn ?? '') <= t.dueDate).length
      const posted = notes.filter((c) => c.authorId === p.id)
      const noteDays = new Set(posted.map((c) => c.at.slice(0, 10))).size
      return {
        person: p,
        open: mine.filter((t) => t.status !== 'Done').length,
        done: done.length,
        onTime,
        overdue: overdue.filter((t) => t.assigneeId === p.id).length,
        notes: posted.length,
        noteDays,
        engagement: days ? Math.min(100, Math.round((noteDays / days) * 100)) : undefined,
        last: posted[0]?.at,
      }
    })
    .filter((r) => r.open || r.done || r.notes || r.overdue)
    .sort((a, b) => b.notes + b.done - (a.notes + a.done))

  // A person keeps the same colour in both charts.
  const colourOf = new Map(rows.map((r, i) => [r.person.id, SLICE_COLOURS[i % SLICE_COLOURS.length]]))
  const statusSlices = (['To Do', 'In Progress', 'Review', 'Done'] as TaskStatus[]).map((s) => ({
    label: TASK_STATUS_LABELS[s], value: tasks.filter((t) => t.status === s).length, colour: STATUS_COLOUR[s],
  }))

  // The notes, a day at a time.
  const byDay = new Map<string, Comment[]>()
  for (const c of notes) {
    const day = c.at.slice(0, 10)
    byDay.set(day, [...(byDay.get(day) ?? []), c])
  }

  const projects = db.projects.filter((p) => db.tasks.some((t) => t.projectId === p.id && teamIds.has(t.assigneeId))).sort((a, b) => a.name.localeCompare(b.name))

  return (
    <div>
      <PageHeader
        title="Task Reports"
        subtitle={`The daily notes written on tasks, with who is posting and finishing work — ${everyone ? 'everyone' : `the ${department} team`}. Filter by person, project and dates.`}
      />

      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-stone-200 bg-white p-3 shadow-card">
        <div className="no-scrollbar flex gap-1 overflow-x-auto">
          {PERIODS.map((p) => (
            <button
              key={p} type="button" onClick={() => setPeriod(p)}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition ${period === p ? 'bg-brand-600 text-white shadow-sm' : 'text-stone-500 hover:bg-stone-100 hover:text-stone-800'}`}
            >
              {PERIOD_LABELS[p]}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          {period === 'custom' && (
            <div className="flex items-center gap-2">
              <input type="date" className="input" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="From" />
              <span className="text-stone-400">–</span>
              <input type="date" className="input" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="To" />
            </div>
          )}
          <select className="input lg:w-52" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label="Employee">
            <option value="">Everyone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className="input lg:w-64" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <SearchInput value={query} onChange={setQuery} placeholder="Search notes…" className="lg:w-64" />
          <span className="whitespace-nowrap text-xs text-stone-400 lg:ml-auto">{describeRange(range)}</span>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Daily Notes" value={notes.length} icon="chat" tone="blue" sub={`${new Set(notes.map((n) => n.authorId)).size} people posting`} />
        <StatTile label="Tasks Completed" value={completed.length} icon="check" tone="green" sub={completed.length ? `${completed.filter((t) => !t.dueDate || (t.doneOn ?? '') <= t.dueDate).length} on time` : undefined} />
        <StatTile label="Open Tasks" value={tasks.filter((t) => t.status !== 'Done').length} icon="clock" tone="amber" />
        <StatTile label="Overdue" value={overdue.length} icon="alert" tone="red" sub="open, past their due date" />
      </div>

      <div className="mb-6 grid gap-4 xl:grid-cols-3">
        <Section title="Engagement" description="Daily notes posted, by person.">
          <div className="p-4">
            <PieChart
              slices={rows.map((r) => ({ label: r.person.name, value: r.notes, colour: colourOf.get(r.person.id) }))}
              centre={String(notes.length)} centreSub="notes" empty="No daily notes in this period."
            />
          </div>
        </Section>
        <Section title="Productivity" description="Tasks completed, by person.">
          <div className="p-4">
            <PieChart
              slices={rows.map((r) => ({ label: r.person.name, value: r.done, colour: colourOf.get(r.person.id) }))}
              centre={String(completed.length)} centreSub="completed" empty="No tasks completed in this period."
            />
          </div>
        </Section>
        <Section title="Where the tasks stand" description="Every task in view, by status, today.">
          <div className="p-4">
            <PieChart slices={statusSlices} centre={String(tasks.length)} centreSub="tasks" empty="No tasks." />
          </div>
        </Section>
      </div>

      <Section
        title="By person" className="mb-6"
        description={days ? `Engagement is the share of the ${days} working day${days === 1 ? '' : 's'} so far in this period with at least one daily note.` : 'Pick a period to see engagement.'}
      >
        {rows.length === 0 ? <EmptyState title="Nothing for these filters." icon="chart" /> : (
          <Table head={['Person', 'Daily notes', 'Engagement', 'Completed', 'On time', 'Open', 'Overdue', 'Last note']}>
            {rows.map((r) => (
              <tr key={r.person.id} className="row-hover">
                <td className="td">
                  <button type="button" onClick={() => setPersonId(r.person.id)} className="flex items-center gap-2.5 text-left" title="Show only this person">
                    <Avatar name={r.person.name} size="sm" src={r.person.photo} />
                    <span>
                      <span className="block font-medium text-stone-900 hover:text-brand-700">{r.person.name}</span>
                      <span className="block text-xs text-stone-400">{r.person.designation}</span>
                    </span>
                  </button>
                </td>
                <td className="td tabular-nums">{r.notes}{r.notes > 0 && <span className="text-xs text-stone-400"> · {r.noteDays} day{r.noteDays === 1 ? '' : 's'}</span>}</td>
                <td className="td">
                  {r.engagement === undefined ? <span className="text-stone-400">—</span> : (
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-stone-100">
                        <span className="block h-full rounded-full" style={{ width: `${r.engagement}%`, background: colourOf.get(r.person.id) }} />
                      </span>
                      <span className="text-xs tabular-nums text-stone-600">{r.engagement}%</span>
                    </span>
                  )}
                </td>
                <td className="td tabular-nums">{r.done}</td>
                <td className="td tabular-nums">{r.done ? `${Math.round((r.onTime / r.done) * 100)}%` : '—'}</td>
                <td className="td tabular-nums">{r.open}</td>
                <td className={`td tabular-nums ${r.overdue ? 'font-semibold text-red-600' : ''}`}>{r.overdue}</td>
                <td className="td whitespace-nowrap text-xs text-stone-500">{r.last ? `${formatDate(r.last.slice(0, 10))}, ${formatTime(r.last.slice(11, 16))}` : '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Section>

      <Section title="Daily notes" description={`${notes.length} note${notes.length === 1 ? '' : 's'}, newest first. Open a task to reply or add one.`}>
        {notes.length === 0 ? <EmptyState title="No daily notes for these filters." hint="Notes are written in a task's panel, under Daily updates." icon="chat" /> : (
          <div className="divide-y divide-stone-100">
            {[...byDay.entries()].map(([day, list]) => (
              <div key={day} className="px-5 py-4">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-stone-400">{day === today() ? 'Today' : formatDateLong(day)}</p>
                <ul className="space-y-3">
                  {list.map((c) => {
                    const task = taskById.get(c.subjectId) as Task
                    const author = db.employees.find((e) => e.id === c.authorId)
                    return (
                      <li key={c.id} className="flex gap-3">
                        <Avatar name={author?.name ?? '?'} size="sm" src={author?.photo} />
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-stone-500">
                            <span className="font-semibold text-stone-800">{author?.name ?? 'Someone'}</span>
                            <span>{formatTime(c.at.slice(11, 16))}</span>
                            <span className="rounded bg-stone-100 px-1.5 py-px text-[11px] font-medium text-stone-600">{TASK_STATUS_LABELS[c.phase as TaskStatus] ?? c.phase}</span>
                          </p>
                          <p className="mt-0.5 text-sm">
                            <Link to={`/tasks/all?open=${task.id}`} className="font-medium text-brand-700 hover:text-brand-800">{task.title}</Link>
                            <span className="text-stone-400"> · {projectName(task.projectId)}{task.assigneeId !== c.authorId && ` · ${name(task.assigneeId)}'s task`}</span>
                          </p>
                          <p className="mt-1 whitespace-pre-line rounded-xl rounded-tl-sm bg-stone-50 px-3 py-2 text-sm text-stone-800">{c.text}</p>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  )
}
