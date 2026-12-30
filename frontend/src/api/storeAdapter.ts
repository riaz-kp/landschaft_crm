import { nextId, nowTime, store, type DbShape } from '../data/store'
import { addDays, capitalizeName, formatCurrency, formatDate, today } from '../domain/format'
import { earnsOvertime, overtimeRule, pastRulesAfter } from '../domain/overtime'
import { LEAD_STATUSES } from '../domain/types'
import type {
  ChatMessage, Clarification, Client, Comment, Consultation, DailyWorkReport, DocumentRecord, Employee, ID,
  Lead, LeadStatus, MaintenanceRecord, MaintenanceVisit, PayRecord, Payment, PaymentFollowUp, Project, ProjectLogEntry, ProjectMessage, Quotation, Settings, SiteVisit,
  Task, TaskStatus, Worker, Reminder, Material, WorkflowStepKey,
} from '../domain/types'
import type { Api, NewProjectInput, VisitReport } from './client'
import { workerSkills } from '../domain/workers'
import { formatArea, isEnquiryCode, normaliseCode, suggestEnquiryCode, suggestProjectCode } from '../domain/projectInfo'
import { applyScope, describePhases } from '../domain/projectScope'
import { projectType } from '../domain/progress'
import { describeSplit, holders, paymentSchedule, stepFor, withCollection, workflowFor, type CollectionRow, type ScheduleRow } from '../domain/workflow'
import { CLIENT_DOCS } from '../domain/clientDocs'
import { nextDocNumber } from '../domain/quotation'
import { moneyLevel } from '../domain/money'

type WithId = { id: ID }

function patchIn<T extends WithId>(list: T[], id: ID, patch: Partial<Omit<T, 'id'>>) {
  const record = list.find((x) => x.id === id)
  if (record) Object.assign(record, patch)
}

/** A patch with its name, if it has one, in capitals at the start of each word. */
function withName<P extends { name?: string }>(patch: P): P {
  return patch.name !== undefined ? { ...patch, name: capitalizeName(patch.name) } : patch
}

function removeFrom<T extends WithId>(list: T[], id: ID) {
  const index = list.findIndex((x) => x.id === id)
  if (index >= 0) list.splice(index, 1)
}

/** A blank issue line, or the literal "Nothing", raises no alert. */
function isRealIssue(text: string): boolean {
  const t = text.trim().toLowerCase()
  return t.length > 0 && t !== 'nothing' && t !== 'nil' && t !== 'none'
}

/** The project's foreman-facing manager, who reviews their reports — or an execution manager when it has none. */
function reviewerFor(projectId: ID, foremanId: ID): ID {
  const project = store.db.projects.find((p) => p.id === projectId)
  const execution = store.db.employees.find((e) => e.role === 'execution_pm' || e.role === 'execution_head')
  return project?.projectManagerId ?? execution?.id ?? foremanId
}

/** Writes one line of a project's history, stamped now. */
function log(db: DbShape, entry: Omit<ProjectLogEntry, 'id' | 'at'>) {
  db.projectLog.push({ ...entry, id: nextId('pl'), at: `${today()}T${nowTime()}` })
}

const nameOf = (db: DbShape, id?: ID) => db.employees.find((e) => e.id === id)?.name ?? '—'

/** Puts a notice on these people's bells. Foremen work from the field app, which has no bell, so they are left out. */
function notify(db: DbShape, input: { to: Employee[]; by: ID; title: string; notes?: string; projectId?: ID; link?: string }) {
  const people = input.to.filter((e) => e.role !== 'foreman')
  if (!people.length) return
  db.reminders.push({
    id: nextId('rm'), title: input.title, date: today(), repeat: 'none', notes: input.notes, projectId: input.projectId,
    createdBy: input.by, forIds: people.map((e) => e.id), doneDates: [], notice: true, link: input.link,
  })
}

/**
 * A lead reaching Scope or Quotation is work for a wing: the scope proposal for
 * the design director and design PMs, the quotation for the execution head and
 * execution PMs. Whoever moved it is not told about their own move.
 */
function notifyLeadStage(db: DbShape, lead: Lead, by?: ID) {
  const wing = lead.status === 'Scope' ? ['design_director', 'design_pm']
    : lead.status === 'Quotation' ? ['execution_head', 'execution_pm'] : null
  if (!wing) return
  const to = db.employees.filter((e) => wing.includes(e.role) && e.id !== by)
  const what = lead.status === 'Scope' ? 'a scope proposal' : 'a quotation'
  notify(db, {
    to, by: by ?? lead.ownerId, link: `/crm/leads?open=${lead.id}`,
    title: `Lead ${lead.name} needs ${what}`,
    notes: `Moved to ${lead.status}${lead.location ? ` · ${lead.location}` : ''}${by ? ` by ${nameOf(db, by)}` : ''}`,
  })
}

/** Tells someone a task is now theirs — unless they gave it to themselves, or it is already done. */
function notifyTask(db: DbShape, task: Task, by: ID, handedOver: boolean, reason?: string) {
  const person = db.employees.find((e) => e.id === task.assigneeId)
  if (!person || task.assigneeId === by || task.status === 'Done') return
  const project = db.projects.find((p) => p.id === task.projectId)
  notify(db, {
    to: [person], by, projectId: task.projectId, link: `/projects/${task.projectId}?tab=tasks`,
    title: `${project ? `${project.code} · ` : ''}${handedOver ? 'Task handed to you' : 'New task'}: ${task.title}`,
    notes: [`Due ${formatDate(task.dueDate)}`, `${task.priority} priority`, `from ${nameOf(db, by)}`, reason?.trim() && `“${reason.trim()}”`]
      .filter(Boolean).join(' · '),
  })
}

/**
 * Tells Accounts about each payment a change to the project brought due, with
 * its amount, and notes it in the project's history without one. `before` is
 * the schedule as it stood before the change. Each payment is told once, and
 * not at all when what the client has paid already covers it.
 */
function flagPaymentsDue(db: DbShape, project: Project, before: ScheduleRow[], by: ID) {
  const was = new Set(before.filter((row) => row.reached).map((row) => row.key))
  const flagged = new Set(project.paymentsFlagged ?? [])
  const received = db.payments.filter((p) => p.projectId === project.id).reduce((sum, p) => sum + p.amount, 0)
  const newly = withCollection(paymentSchedule(project, db.settings), received)
    .filter((row) => row.reached && !was.has(row.key) && !flagged.has(row.key))
  if (!newly.length) return
  project.paymentsFlagged = [...flagged, ...newly.map((row) => row.key)]
  const accounts = holders(db.employees, ['accounts'])
  const others = accounts.filter((e) => e.id !== by)
  const told = others.length ? others : accounts
  for (const row of newly.filter((r) => !r.collected)) {
    const amount = row.amount !== undefined ? `${formatCurrency(row.amount)} (${row.percent}%)` : `${row.percent}%, value not set yet`
    notify(db, {
      to: told, by, projectId: project.id, link: `/projects/${project.id}?tab=accounts`,
      title: `${project.code} · Payment due: ${row.stage.toLowerCase()} ${row.label}, ${amount}`,
      notes: `${project.name} · ${row.dueWhen}`,
    })
    log(db, {
      projectId: project.id, kind: 'payment-due', byId: by, title: `${row.stage} — ${row.label}`,
      detail: [row.dueWhen, told.length && `told ${told.map((e) => e.name).join(', ')}`].filter(Boolean).join(' · '),
    })
  }
}

/**
 * Tells people a payment came in. Those who may see Accounts get the amount,
 * the slabs it settled and what is still due; everyone else only hears that an
 * amount was collected, against which slab, with no figures. `before` is the
 * schedule with what was collected before this payment.
 */
function notifyPaymentReceived(db: DbShape, project: Project, payment: Payment, before: CollectionRow[], by: ID) {
  const received = db.payments.filter((p) => p.projectId === project.id).reduce((sum, p) => sum + p.amount, 0)
  const after = withCollection(paymentSchedule(project, db.settings), received)
  const was = new Map(before.map((row) => [row.key, row]))
  // The slabs this payment put money towards, and whether it finished them.
  const touched = after.filter((row) => row.outstanding !== undefined && row.outstanding < (was.get(row.key)?.outstanding ?? row.outstanding))
  const slab = (row: CollectionRow) => `${row.stage.toLowerCase()} ${row.label}`
  const towards = touched.map((row) => (row.collected ? slab(row) : `part of ${slab(row)}`)).join(', ')

  const stages = new Set(touched.map((row) => row.stage))
  const people = [
    ...holders(db.employees, ['ceo', 'accounts']),
    ...db.employees.filter((e) => e.id === project.projectManagerId),
    ...(stages.has('Design') ? holders(db.employees, ['design_director']) : []),
    ...(stages.has('Execution') ? holders(db.employees, ['execution_head']) : []),
  ]
  const told = [...new Map(people.filter((e) => e.id !== by).map((e) => [e.id, e])).values()]
  const seesMoney = (e: Employee) => moneyLevel(db.settings.permissions, e, project) === 'all'
  const withMoney = told.filter(seesMoney)
  const withoutMoney = told.filter((e) => !seesMoney(e))

  const stillDue = after.filter((row) => row.reached && !row.collected && row.outstanding !== undefined)
    .reduce((sum, row) => sum + (row.outstanding ?? 0), 0)
  notify(db, {
    to: withMoney, by, projectId: project.id, link: `/projects/${project.id}?tab=accounts`,
    title: `${project.code} · Payment received: ${formatCurrency(payment.amount)}${towards ? ` towards ${towards}` : ''}`,
    notes: [
      project.name, `${payment.method}${payment.reference ? ` ${payment.reference}` : ''}`,
      stillDue >= 0.5 ? `${formatCurrency(stillDue)} still due` : 'nothing due now', `recorded by ${nameOf(db, by)}`,
    ].join(' · '),
  })
  notify(db, {
    to: withoutMoney, by, projectId: project.id, link: `/projects/${project.id}`,
    title: `${project.code} · Amount collected${towards ? ` — ${towards}` : ''}`,
    notes: project.name,
  })
}

/** "Status: In Progress → Completed · Area: — → 4,500 sq ft" for the fields a project edit changed. */
function describeChanges(db: DbShape, before: Project, patch: Partial<Project>): string {
  const shown: { label: string; value: (p: Partial<Project>) => string }[] = [
    { label: 'Name', value: (p) => p.name ?? '' },
    { label: 'Code', value: (p) => p.code ?? '' },
    { label: 'Project type', value: (p) => p.category ?? '' },
    { label: 'Positioning', value: (p) => p.positioning ?? '' },
    { label: 'Area', value: (p) => formatArea(p) },
    { label: 'Status', value: (p) => p.status ?? '' },
    { label: 'Client', value: (p) => (p.clientId ? db.clients.find((c) => c.id === p.clientId)?.name ?? '' : '') },
    { label: 'Site', value: (p) => p.siteLocation ?? '' },
    { label: 'Manager', value: (p) => (p.projectManagerId ? nameOf(db, p.projectManagerId) : '') },
    { label: 'Start', value: (p) => (p.startDate ? formatDate(p.startDate) : '') },
    { label: 'Due', value: (p) => (p.expectedCompletion ? formatDate(p.expectedCompletion) : '') },
    { label: 'Value', value: (p) => (p.value !== undefined ? formatCurrency(p.value) : '') },
    { label: 'Design value', value: (p) => (p.designValue ? formatCurrency(p.designValue) : '') },
    { label: 'Execution value', value: (p) => (p.executionValue ? formatCurrency(p.executionValue) : '') },
    { label: 'Execution split', value: (p) => describeSplit(p.executionSplit) },
    { label: 'Budget', value: (p) => (p.budget ? formatCurrency(p.budget) : '') },
    { label: 'Fee basis', value: (p) => p.feeBasis ?? '' },
    { label: 'Next action', value: (p) => p.nextAction ?? '' },
    { label: 'Site visit before proposal', value: (p) => (p.siteVisitRequired ? 'Required' : '') },
    { label: 'Services', value: (p) => (p.services ? projectType(p as Project) : '') },
    { label: 'Phases', value: (p) => (p.design && p.execution ? describePhases(p as Project) : '') },
    { label: 'Plants app project', value: (p) => p.plantsProject?.name ?? '' },
  ]
  const after = { ...before, ...patch }
  return shown
    .map(({ label, value }) => [label, value(before), value(after)] as const)
    .filter(([, from, to]) => from !== to)
    .map(([label, from, to]) => `${label}: ${from || '—'} → ${to || '—'}`)
    .join(' · ')
}

/** The checklist steps (domain/commercial) a document's new status completes. */
const CHECKLIST_ON_STATUS: Record<Quotation['kind'], Partial<Record<Quotation['status'], string[]>>> = {
  BOQ: { Sent: ['boq.shared'], Accepted: ['boq.shared', 'boq.approved'] },
  Quotation: { Sent: ['qt.sent'], Accepted: ['qt.sent', 'qt.accepted'] },
  Scope: { Sent: ['sc.sent'], Accepted: ['sc.sent', 'sc.accepted'] },
}

/** The Workflow tab steps (domain/workflow) a document's new status completes, in order. */
const WORKFLOW_ON_STATUS: Record<Quotation['kind'], Partial<Record<Quotation['status'], WorkflowStepKey[]>>> = {
  BOQ: { Sent: ['boqSent'], Accepted: ['boqSent'] },
  Quotation: { Sent: ['quotationSent'], Accepted: ['quotationSent', 'quotationApproved'] },
  Scope: { Sent: ['scopeToClient'], Accepted: ['scopeToClient', 'clientApproved'] },
}

/**
 * Ticks one Workflow step: writes the project history and puts a notice on
 * the bell of everyone who acts next, then flags any payment it brings due.
 */
function tickStep(db: DbShape, project: Project, key: WorkflowStepKey, by: ID) {
  const step = stepFor(key)
  const before = paymentSchedule(project, db.settings)
  project.workflow = { ...project.workflow, [key]: { done: true, by, on: today() } }
  const notice = step.notice(project, db.settings)
  // Not the person ticking it — unless the next move is theirs alone, like planning the site visit.
  const notified = holders(db.employees, step.notify)
  const others = notified.filter((e) => e.id !== by)
  const told = others.length ? others : notified
  log(db, {
    projectId: project.id, kind: 'workflow-step', byId: by, title: step.label,
    detail: told.length ? `${notice} · told ${told.map((e) => e.name).join(', ')}` : undefined,
  })
  // An enquiry is not in front of the wider team yet; its history still records the step.
  if (!project.enquiry) {
    notify(db, { to: told, by, title: `${project.code} · ${notice}`, notes: project.name, projectId: project.id, link: `/projects/${project.id}?tab=workflow` })
  }
  // The payment a step brings due goes to Accounts from the schedule, with its amount.
  flagPaymentsDue(db, project, before, by)
}

/** Moves a lead on to a later stage; one already further along, won or lost stays where it is. */
function advanceLead(lead: Lead | undefined, to: LeadStatus) {
  if (!lead || lead.status === 'Won' || lead.status === 'Lost') return
  if (LEAD_STATUSES.indexOf(lead.status) < LEAD_STATUSES.indexOf(to)) lead.status = to
}

/** Makes a client from a lead, inside a store update, and marks the lead won. */
function makeClient(db: DbShape, lead: Lead): Client {
  const client: Client = {
    id: nextId('c'),
    name: capitalizeName(lead.name || 'New Client'),
    phone: lead.phone ?? '',
    // The lead's WhatsApp carries over; older leads without one fall back to the phone.
    whatsapp: lead.whatsapp || lead.phone || '',
    email: lead.email,
    address: lead.location ?? '',
    leadId: lead.id,
    createdAt: today(),
  }
  db.clients.push(client)
  lead.status = 'Won'
  lead.clientId = client.id
  return client
}

/**
 * A lead is won: it is marked Won, and each enquiry project opened for it is
 * confirmed — it gets the lead's client (made now if there is none yet), with
 * its documents, and appears in Projects, the dashboards and the reports.
 */
function winLead(db: DbShape, leadId: ID, by?: ID) {
  const lead = db.leads.find((l) => l.id === leadId)
  if (!lead) return
  lead.status = 'Won'
  const enquiries = db.projects.filter((p) => p.leadId === leadId && p.enquiry)
  if (!enquiries.length) return
  const clientId = lead.clientId && db.clients.some((c) => c.id === lead.clientId) ? lead.clientId : makeClient(db, lead).id
  for (const project of enquiries) {
    project.enquiry = undefined
    project.clientId = clientId
    // It takes the next code in the company's series; documents already numbered keep their numbers.
    if (isEnquiryCode(project.code)) project.code = suggestProjectCode(db.projects)
    for (const list of [db.quotations, db.payments, db.documents, db.followUps, db.clarifications]) {
      for (const record of list as { projectId?: ID; clientId?: ID }[]) {
        if (record.projectId === project.id) record.clientId = clientId
      }
    }
    if (by) log(db, { projectId: project.id, kind: 'project-edited', byId: by, title: 'Lead won — project confirmed', detail: `${lead.name} is now a client; the project shows in Projects` })
  }
}

/** A visit report as stored on the visit. */
/** The foremen on a project's running AMC teams — the contracts' teams and their visits'. */
function amcForemen(db: DbShape, projectId: ID): Set<ID> {
  const foremen = new Set(db.employees.filter((e) => e.role === 'foreman').map((e) => e.id))
  const ids = db.maintenance
    .filter((m) => m.projectId === projectId && m.endDate >= today())
    .flatMap((m) => [...m.teamIds, ...m.visits.flatMap((v) => v.teamIds)])
  return new Set(ids.filter((id) => foremen.has(id)))
}

/**
 * Keeps a project's AMC foremen assigned to its site, so it shows under My
 * Sites in their field app (which cannot read AMC contracts). Assignments made
 * this way carry `amc` and go when the foreman is off every AMC team of the site.
 */
function syncAmcForemen(db: DbShape, projectId: ID) {
  const onTeam = amcForemen(db, projectId)
  const here = db.siteAssignments.filter((a) => a.projectId === projectId)
  const add = [...onTeam].filter((id) => !here.some((a) => a.foremanId === id))
  const leaving = here.filter((a) => a.amc && !onTeam.has(a.foremanId))
  // Someone planned on the site from today on stays, now as a foreman put there by hand.
  const planned = leaving.filter((a) => a.days?.some((d) => d >= today()))
  const drop = leaving.filter((a) => !planned.includes(a))
  if (!add.length && !leaving.length) return
  for (const a of planned) delete a.amc
  db.siteAssignments = [
    ...db.siteAssignments.filter((a) => !drop.includes(a)),
    ...add.map((foremanId) => ({ foremanId, projectId, amc: true })),
  ]
}

function reportFields(report: VisitReport): Pick<MaintenanceVisit, 'notes' | 'issues' | 'photos' | 'files' | 'photoCount'> {
  return {
    notes: report.notes,
    issues: report.issues.filter((i) => i.trim()),
    photos: report.photos,
    files: report.files,
    photoCount: report.photos.length,
  }
}

/** Moves a task to a new status, keeping its completion details and the project history in step. */
function changeStatus(db: DbShape, task: Task, status: TaskStatus, by: ID, note?: string) {
  const from = task.status
  task.status = status
  if (from === status) {
    // Editing the note on a task that is already done.
    if (status === 'Done' && note !== undefined) task.doneNote = note.trim() || undefined
    return
  }
  if (status === 'Done') {
    task.doneOn = today()
    task.doneBy = by
    task.doneNote = note?.trim() || undefined
    log(db, { projectId: task.projectId, taskId: task.id, kind: 'task-done', byId: by, title: task.title, detail: task.doneNote })
  } else if (from === 'Done') {
    log(db, {
      projectId: task.projectId, taskId: task.id, kind: 'task-reopened', byId: by, title: task.title,
      detail: `Moved back to ${status}${task.doneNote ? `. It had been closed with: “${task.doneNote}”` : ''}`,
    })
    task.doneOn = undefined
    task.doneBy = undefined
    task.doneNote = undefined
  }
}

export const adapter: Api = {
  projects: {
    create(input: NewProjectInput, by): Project {
      const id = nextId('p')
      const project: Project = {
        id,
        code: normaliseCode(input.code) || suggestProjectCode(store.db.projects),
        name: capitalizeName(input.name),
        category: input.category,
        positioning: input.positioning,
        area: input.area || undefined,
        areaUnit: input.area ? input.areaUnit ?? 'sq ft' : undefined,
        clientDocs: input.clientDocs,
        clientId: input.clientId,
        siteLocation: input.siteLocation,
        projectManagerId: input.projectManagerId,
        startDate: input.startDate,
        expectedCompletion: input.expectedCompletion,
        status: 'Planning',
        ...applyScope(input),
        value: input.value,
        designValue: input.designValue || undefined,
        executionValue: input.executionValue || undefined,
        executionSplit: input.executionSplit,
        budget: input.budget || undefined,
        requirement: input.requirement?.trim() || undefined,
        siteVisitRequired: input.siteVisitRequired || undefined,
        feeBasis: input.feeBasis,
        nextAction: input.nextAction,
        delayed: false,
        siteCoords: input.siteCoords,
        checklist: {},
        leadId: input.leadId,
        enquiry: input.enquiry || undefined,
      }
      store.update((db) => {
        db.projects.push(project)
        for (const link of input.documentLinks ?? []) {
          db.documents.push({
            id: nextId('d'), name: link.name, projectId: id, clientId: input.clientId, file: link.url,
            category: 'Other', uploadedBy: by, uploadedAt: today(),
          })
        }
        for (const doc of input.clientDocFiles ?? []) {
          db.documents.push({
            id: nextId('d'), name: doc.name, file: doc.file, sizeKb: doc.sizeKb, projectId: id, clientId: input.clientId,
            // Filed on the client's record too, under the department that uses it — as from the Client Documents tab.
            department: input.services.design ? 'Design' : 'Execution', clientDoc: doc.key,
            category: CLIENT_DOCS.find((d) => d.key === doc.key)?.category ?? 'Other', uploadedBy: by, uploadedAt: today(),
          })
        }
        // The design wing's first job is the scope proposal — given to the Design Director straight away.
        const designHead = db.employees.find((e) => e.role === 'design_director') ?? db.employees.find((e) => e.role === 'design_pm')
        if (input.services.design && designHead) {
          const task: Task = {
            id: nextId('t'), projectId: id, title: input.siteVisitRequired ? 'Prepare scope proposal (after the site visit)' : 'Prepare scope proposal',
            description: input.requirement?.trim() || undefined, assigneeId: designHead.id, status: 'To Do', priority: 'High',
            dueDate: addDays(today(), 3),
          }
          db.tasks.push(task)
          log(db, { projectId: id, taskId: task.id, kind: 'task-created', byId: by, title: task.title, toId: task.assigneeId, detail: 'Assigned automatically when the project was opened' })
          notifyTask(db, task, by, false)
        }
        // Selling AMC with the project opens its maintenance contract straight away.
        if (input.services.amc && input.amc) {
          db.maintenance.push({ ...input.amc, id: nextId('m'), projectId: id, type: 'AMC', visits: [] })
          syncAmcForemen(db, id)
        }
      })
      return project
    },

    update(projectId, patch, by) {
      if (patch.name !== undefined) patch = { ...patch, name: capitalizeName(patch.name) }
      store.update((db) => {
        const project = db.projects.find((p) => p.id === projectId)
        if (!project) return
        const changes = by ? describeChanges(db, project, patch) : ''
        const before = paymentSchedule(project, db.settings)
        // A project moved to another client takes its documents and money records along.
        const newClient = patch.clientId && patch.clientId !== project.clientId ? patch.clientId : undefined
        Object.assign(project, patch)
        if (newClient) {
          for (const list of [db.quotations, db.payments, db.documents, db.followUps, db.clarifications]) {
            for (const record of list as { projectId?: ID; clientId?: ID }[]) {
              if (record.projectId === projectId) record.clientId = newClient
            }
          }
        }
        if (by && changes) log(db, { projectId, kind: 'project-edited', byId: by, title: 'Project details updated', detail: changes })
        // Marking it Completed, or a phase reaching 100%, can bring payments due.
        if (by) flagPaymentsDue(db, project, before, by)
      })
    },

    setClientDoc(projectId, key, tick, by) {
      store.update((db) => {
        const project = db.projects.find((p) => p.id === projectId)
        if (!project) return
        const docs = { ...project.clientDocs }
        if (tick) docs[key] = { ...tick, by, on: tick.on ?? today() }
        else delete docs[key]
        project.clientDocs = docs
      })
    },

    setChecklist(projectId, itemId, done, by) {
      store.update((db) => {
        const project = db.projects.find((p) => p.id === projectId)
        if (!project) return
        project.checklist = { ...project.checklist, [itemId]: done ? { done, by, on: today() } : { done } }
      })
    },

    setWorkflowStep(projectId, key, done, by) {
      store.update((db) => {
        const project = db.projects.find((p) => p.id === projectId)
        if (!project) return
        if (done) return tickStep(db, project, key, by)
        project.workflow = { ...project.workflow, [key]: { done } }
        log(db, { projectId, kind: 'workflow-step', byId: by, title: `Reopened — ${stepFor(key).label}` })
      })
    },

    setForemen(projectId, foremanIds) {
      store.update((db) => {
        // Those already there keep their planned days, and the AMC mark, so they still go when they leave its team.
        const here = new Map(db.siteAssignments.filter((a) => a.projectId === projectId).map((a) => [a.foremanId, a]))
        db.siteAssignments = [
          ...db.siteAssignments.filter((a) => a.projectId !== projectId),
          ...[...new Set(foremanIds)].map((foremanId) => here.get(foremanId) ?? { foremanId, projectId }),
        ]
      })
    },

    planForemanDay(foremanId, projectId, date, on) {
      store.update((db) => {
        let assignment = db.siteAssignments.find((a) => a.foremanId === foremanId && a.projectId === projectId)
        if (!assignment) {
          if (!on) return
          assignment = { foremanId, projectId }
          db.siteAssignments.push(assignment)
        }
        const others = (assignment.days ?? []).filter((d) => d !== date)
        assignment.days = on ? [...others, date].sort() : others
      })
    },

    setPhaseProgress(projectId, phaseKey, progress, by) {
      store.update((db) => {
        const project = db.projects.find((p) => p.id === projectId)
        if (!project) return
        const before = paymentSchedule(project, db.settings)
        const clamped = Math.max(0, Math.min(100, Math.round(progress)))
        if (phaseKey in project.design) {
          project.design[phaseKey as keyof typeof project.design].progress = clamped
        } else if (phaseKey in project.execution) {
          project.execution[phaseKey as keyof typeof project.execution].progress = clamped
        }
        // A phase reaching 100% can bring the next payment due.
        flagPaymentsDue(db, project, before, by)
      })
    },
  },

  reports: {
    draftFor(projectId, foremanId, date) {
      const existing = store.db.reports.find(
        (r) => r.projectId === projectId && r.foremanId === foremanId && r.date === date,
      )
      if (existing) return existing

      const project = store.db.projects.find((p) => p.id === projectId)
      const report: DailyWorkReport = {
        id: nextId('r'),
        projectId,
        siteLocation: project?.siteLocation ?? '',
        date,
        foremanId,
        // Every active worker starts unticked; the foreman marks who turned up.
        attendance: store.db.workers
          .filter((w) => w.active)
          .map((w) => ({ workerId: w.id, present: false })),
        startTime: '',
        endTime: '',
        workDone: [''],
        issues: [''],
        nextDayPlan: [''],
        ta: [],
        photos: [],
        status: 'Draft',
      }
      // Not stored yet: opening the form on a day with no work leaves no empty
      // report behind. The first change, or Submit, stores it.
      return report
    },

    save(report) {
      store.update((db) => {
        const index = db.reports.findIndex((r) => r.id === report.id)
        if (index >= 0) db.reports[index] = report
        else db.reports.push(report)
      })
    },

    submit(reportId, foremanId) {
      store.update((db) => {
        const report = db.reports.find((r) => r.id === reportId)
        if (!report) return
        report.status = 'Submitted'
        report.submittedAt = nowTime()
        report.submittedBy = foremanId
        report.reviewNote = undefined

        // Anything other than "Nothing" becomes an alert for the Execution PM.
        const assignedTo = reviewerFor(report.projectId, foremanId)
        for (const text of report.issues) {
          if (!isRealIssue(text)) continue
          const duplicate = db.issues.some((i) => i.reportId === report.id && i.text === text.trim())
          if (duplicate) continue
          db.issues.push({
            id: nextId('i'),
            projectId: report.projectId,
            reportId: report.id,
            text: text.trim(),
            raisedBy: foremanId,
            assignedTo,
            date: report.date,
            status: 'Open',
          })
        }
      })
    },

    approve(reportId, reviewerId, note) {
      store.update((db) => {
        const report = db.reports.find((r) => r.id === reportId)
        if (!report) return
        report.status = 'Approved'
        report.reviewedAt = nowTime()
        report.reviewedBy = reviewerId
        report.reviewNote = note

        // An approved report feeds the next day's plan into real tasks.
        const project = db.projects.find((p) => p.id === report.projectId)
        const created: Task[] = []
        for (const line of report.nextDayPlan) {
          if (!line.trim()) continue
          const already = db.tasks.some((t) => t.fromReportId === report.id && t.title === line.trim())
          if (already) continue
          const task: Task = {
            id: nextId('t'),
            projectId: report.projectId,
            title: line.trim(),
            assigneeId: project?.projectManagerId ?? reviewerId,
            status: 'To Do',
            priority: 'Medium',
            dueDate: addDays(report.date, 1),
            fromReportId: report.id,
          }
          db.tasks.push(task)
          created.push(task)
          log(db, {
            projectId: task.projectId, taskId: task.id, kind: 'task-created', byId: reviewerId, title: task.title,
            toId: task.assigneeId, detail: `From the next-day plan in the daily report of ${formatDate(report.date)}`,
          })
        }
        // One notice for the lot, rather than one per line of the plan.
        if (created.length === 1) notifyTask(db, created[0], reviewerId, false)
        const assignee = db.employees.find((e) => e.id === created[0]?.assigneeId)
        if (created.length > 1 && assignee && assignee.id !== reviewerId) {
          notify(db, {
            to: [assignee], by: reviewerId, projectId: report.projectId, link: `/projects/${report.projectId}?tab=tasks`,
            title: `${project ? `${project.code} · ` : ''}${created.length} new tasks from the daily report of ${formatDate(report.date)}`,
            notes: created.map((t) => t.title).join(' · '),
          })
        }
      })
    },

    sendBack(reportId, reviewerId, note) {
      store.update((db) => {
        const report = db.reports.find((r) => r.id === reportId)
        if (!report) return
        report.status = 'Sent Back'
        report.reviewedAt = nowTime()
        report.reviewedBy = reviewerId
        report.reviewNote = note
      })
    },

    remove(reportId, by) {
      store.update((db) => {
        const report = db.reports.find((r) => r.id === reportId)
        if (!report) return
        log(db, {
          projectId: report.projectId, kind: 'project-edited', byId: by, title: 'Daily report deleted',
          detail: `${nameOf(db, report.foremanId)}'s report of ${formatDate(report.date)}`,
        })
        db.issues = db.issues.filter((i) => i.reportId !== reportId)
        removeFrom(db.reports, reportId)
      })
    },
  },

  leads: {
    create(input): Lead {
      const lead: Lead = { ...input, name: capitalizeName(input.name), id: nextId('l'), createdAt: today() }
      store.update((db) => {
        db.leads.unshift(lead)
        notifyLeadStage(db, lead)
      })
      return lead
    },
    update(leadId, patch) {
      store.update((db) => patchIn(db.leads, leadId, withName(patch)))
    },
    remove(leadId) {
      store.update((db) => {
        removeFrom(db.leads, leadId)
        // Visits booked against the lead go with it; a converted client stays.
        db.siteVisits = db.siteVisits.filter((v) => v.leadId !== leadId)
        db.comments = db.comments.filter((c) => !(c.subject === 'lead' && c.subjectId === leadId))
        // An enquiry opened for it, never confirmed, goes too, with its scope or quotation and tasks.
        const enquiries = new Set(db.projects.filter((p) => p.leadId === leadId && p.enquiry).map((p) => p.id))
        if (enquiries.size) {
          db.projects = db.projects.filter((p) => !enquiries.has(p.id))
          db.quotations = db.quotations.filter((q) => !enquiries.has(q.projectId))
          db.tasks = db.tasks.filter((t) => !enquiries.has(t.projectId))
        }
        // A confirmed project keeps going without the lead.
        for (const project of db.projects) if (project.leadId === leadId) project.leadId = undefined
      })
    },

    setStatus(leadId, status, by) {
      store.update((db) => {
        if (status === 'Won') return winLead(db, leadId, by)
        const lead = db.leads.find((l) => l.id === leadId)
        if (!lead || lead.status === status) return
        lead.status = status
        notifyLeadStage(db, lead, by)
      })
    },

    setSent(leadId, kind, sent, by) {
      store.update((db) => {
        const lead = db.leads.find((l) => l.id === leadId)
        if (!lead) return
        const field = kind === 'Scope' ? 'scopeSent' : 'quotationSent'
        if (sent) lead[field] = today()
        else delete lead[field]
        db.comments.push({
          id: nextId('cm'), subject: 'lead', subjectId: leadId, phase: lead.status, authorId: by, at: `${today()}T${nowTime()}`,
          text: `${kind} marked ${sent ? 'sent to the client' : 'not sent'}.`,
        })
      })
    },

    convert(leadId, by): Client {
      let client: Client | undefined
      store.update((db) => {
        const lead = db.leads.find((l) => l.id === leadId)
        if (!lead) return
        client = makeClient(db, lead)
        // Its enquiry projects are confirmed along with it.
        winLead(db, leadId, by)
      })
      return client ?? { id: '', name: '', phone: '', whatsapp: '', address: '', createdAt: today() }
    },

    openEnquiry(leadId, input, by): Project {
      const lead = store.db.leads.find((l) => l.id === leadId)
      const project = adapter.projects.create({
        ...input,
        code: suggestEnquiryCode(store.db.projects),
        clientId: lead?.clientId ?? '',
        siteLocation: input.siteLocation || lead?.location || '',
        siteCoords: input.siteCoords ?? lead?.coords,
        startDate: today(),
        expectedCompletion: addDays(today(), 90),
        value: 0,
        requirement: lead?.requirement,
        designPhases: { concept: true, presentation: true, detailing1: true, detailing2: true, documentation: true },
        executionPhases: { hardscape: true, softscape: true, mep: false, irrigation: false, electrical: false, drainage: false },
        leadId,
        enquiry: true,
      }, by)
      store.update((db) => {
        log(db, { projectId: project.id, kind: 'project-edited', byId: by, title: 'Opened from a lead', detail: `For ${lead?.name ?? 'the lead'}'s ${input.services.design ? 'scope' : 'quotation'}. It shows in Projects once the lead is won.` })
      })
      return project
    },
  },

  comments: {
    add(input, by): Comment {
      const record: Comment = { ...input, text: input.text.trim(), authorId: by, id: nextId('cm'), at: `${today()}T${nowTime()}` }
      store.update((db) => {
        db.comments.push(record)
        const author = nameOf(db, by)
        const short = record.text.length > 120 ? `${record.text.slice(0, 117)}…` : record.text
        if (record.subject === 'task') {
          const task = db.tasks.find((t) => t.id === record.subjectId)
          if (!task) return
          // The assignee's daily update goes to whoever gave the task; anyone else's note goes to the assignee too.
          const to = db.employees.filter((e) => e.id !== by && (e.id === task.assigneeId || e.id === task.assignedById))
          notify(db, { to, by, projectId: task.projectId, link: `/tasks/mine?open=${task.id}`, title: `${author} on “${task.title}”: ${short}`, notes: `${record.phase} update` })
        } else {
          const lead = db.leads.find((l) => l.id === record.subjectId)
          if (!lead) return
          const to = db.employees.filter((e) => e.id !== by && e.id === lead.ownerId)
          notify(db, { to, by, link: `/crm/leads?open=${lead.id}`, title: `${author} on lead ${lead.name}: ${short}`, notes: `${record.phase} stage` })
        }
      })
      return record
    },
    edit(commentId, text) {
      store.update((db) => patchIn(db.comments, commentId, { text: text.trim(), editedAt: `${today()}T${nowTime()}` }))
    },
    remove(commentId) {
      store.update((db) => removeFrom(db.comments, commentId))
    },
  },

  clients: {
    create(input): Client {
      const client: Client = { ...input, name: capitalizeName(input.name), id: nextId('c'), createdAt: today() }
      store.update((db) => {
        db.clients.push(client)
      })
      return client
    },
    update(clientId, patch) {
      store.update((db) => patchIn(db.clients, clientId, withName(patch)))
    },
    /** Callers block this while the client still has projects. */
    remove(clientId) {
      store.update((db) => {
        removeFrom(db.clients, clientId)
        for (const lead of db.leads) if (lead.clientId === clientId) lead.clientId = undefined
        db.clarifications = db.clarifications.filter((c) => c.clientId !== clientId)
        db.chatMessages = db.chatMessages.filter((c) => c.clientId !== clientId)
        db.followUps = db.followUps.filter((f) => f.clientId !== clientId)
        db.siteVisits = db.siteVisits.filter((v) => v.clientId !== clientId)
      })
    },
  },

  clarifications: {
    create(input): Clarification {
      const record: Clarification = { ...input, id: nextId('cl'), status: 'Open' }
      store.update((db) => {
        db.clarifications.push(record)
      })
      return record
    },
    resolve(clarificationId, answer, answeredBy) {
      store.update((db) => {
        const record = db.clarifications.find((c) => c.id === clarificationId)
        if (!record) return
        record.status = 'Resolved'
        record.answer = answer
        record.answeredBy = answeredBy
        record.answeredOn = today()
      })
    },
  },

  chat: {
    post(input): ChatMessage {
      const message: ChatMessage = { ...input, id: nextId('ch'), at: `${today()}T${nowTime()}` }
      store.update((db) => {
        db.chatMessages.push(message)
      })
      return message
    },
  },

  payments: {
    record(input, by): Payment {
      const project = store.db.projects.find((p) => p.id === input.projectId)
      const payment: Payment = { ...input, id: nextId('pay'), clientId: project?.clientId ?? '', byId: by }
      store.update((db) => {
        const project = db.projects.find((p) => p.id === input.projectId)
        const received = db.payments.filter((p) => p.projectId === input.projectId).reduce((sum, p) => sum + p.amount, 0)
        const before = project ? withCollection(paymentSchedule(project, db.settings), received) : []
        db.payments.push(payment)
        if (project) notifyPaymentReceived(db, project, payment, before, by)
      })
      return payment
    },

    remove(paymentId, by) {
      store.update((db) => {
        const payment = db.payments.find((p) => p.id === paymentId)
        if (!payment) return
        removeFrom(db.payments, paymentId)
        log(db, {
          projectId: payment.projectId, kind: 'payment-removed', byId: by,
          title: `${formatCurrency(payment.amount)} of ${formatDate(payment.date)}`,
          detail: [payment.method, payment.reference].filter(Boolean).join(' · '),
        })
      })
    },
  },

  followUps: {
    create(input): PaymentFollowUp {
      const record: PaymentFollowUp = { ...input, id: nextId('fu') }
      store.update((db) => {
        db.followUps.push(record)
      })
      return record
    },
  },

  documents: {
    create(input): DocumentRecord {
      const record: DocumentRecord = { ...input, id: nextId('d') }
      store.update((db) => {
        db.documents.push(record)
      })
      return record
    },
    remove(documentId) {
      store.update((db) => removeFrom(db.documents, documentId))
    },
  },

  employees: {
    create(input): Employee {
      const employee: Employee = { ...input, name: capitalizeName(input.name), id: nextId('e') }
      store.update((db) => {
        db.employees.push(employee)
      })
      return employee
    },
    update(employeeId, patch) {
      store.update((db) => patchIn(db.employees, employeeId, withName(patch)))
    },
    remove(employeeId) {
      store.update((db) => {
        // Their direct reports move up to whoever they reported to.
        const leaving = db.employees.find((e) => e.id === employeeId)
        removeFrom(db.employees, employeeId)
        for (const e of db.employees) if (e.reportsTo === employeeId) e.reportsTo = leaving?.reportsTo
        db.attendance = db.attendance.filter((a) => !(a.kind === 'employee' && a.personId === employeeId))
        db.siteAssignments = db.siteAssignments.filter((a) => a.foremanId !== employeeId)
      })
    },
  },

  workers: {
    create(input): Worker {
      const worker: Worker = { ...input, name: capitalizeName(input.name), id: nextId('w') }
      store.update((db) => {
        db.workers.push(worker)
      })
      return worker
    },
    update(workerId, patch) {
      store.update((db) => patchIn(db.workers, workerId, withName(patch)))
    },
    /** Past reports keep the worker's lines; they simply show the id. Deactivate to keep history readable. */
    remove(workerId) {
      store.update((db) => {
        removeFrom(db.workers, workerId)
        db.attendance = db.attendance.filter((a) => !(a.kind === 'worker' && a.personId === workerId))
      })
    },
    addSkill(name) {
      const clean = name.trim().replace(/\s+/g, ' ')
      const existing = workerSkills(store.db).find((s) => s.toLowerCase() === clean.toLowerCase())
      if (existing) {
        if (!store.db.settings.workerSkills.includes(existing)) {
          store.update((db) => { db.settings.workerSkills = [...db.settings.workerSkills, existing] })
        }
        return existing
      }
      store.update((db) => { db.settings.workerSkills = [...db.settings.workerSkills, clean] })
      return clean
    },
    renameSkill(from, to) {
      const clean = to.trim().replace(/\s+/g, ' ')
      if (!clean || clean === from) return
      store.update((db) => {
        const rest = db.settings.workerSkills.filter((s) => s !== from && s.toLowerCase() !== clean.toLowerCase())
        db.settings.workerSkills = [...rest, clean]
        for (const w of db.workers) if (w.skill === from) w.skill = clean
      })
    },
    removeSkill(name) {
      store.update((db) => { db.settings.workerSkills = db.settings.workerSkills.filter((s) => s !== name) })
    },
  },

  attendance: {
    set(kind, personId, date, patch) {
      store.update((db) => {
        const index = db.attendance.findIndex((a) => a.kind === kind && a.personId === personId && a.date === date)
        if (patch === null) {
          if (index >= 0) db.attendance.splice(index, 1)
          return
        }
        const existing = index >= 0 ? db.attendance[index] : undefined
        const status = patch.status ?? existing?.status ?? 'Present'
        const working = (s?: string) => s === 'Present' || s === 'Half Day'
        // A field named in the patch wins even when it is empty, so a time can be cleared.
        const pick = <K extends 'checkIn' | 'checkOut'>(key: K) =>
          key in patch ? patch[key] || undefined : existing?.[key]

        // Someone newly marked in gets the working hours from Settings. Switching between a
        // full and a half day moves a time out that was still the default along with it.
        // Site workers and foremen have their own hours.
        const overtime = overtimeRule(db)
        const crew = earnsOvertime(kind, personId, overtime)
        const hours = crew ? overtime.on(date) : db.settings.workHours
        const defaultOut = status === 'Half Day' ? hours.halfDayEnd : hours.end
        const otherOut = status === 'Half Day' ? hours.end : hours.halfDayEnd
        const wasWorking = working(existing?.status)
        const keptOut = existing?.checkOut === otherOut ? defaultOut : existing?.checkOut

        const entry = {
          kind, personId, date, status,
          // Leave and absence clear the times.
          checkIn: working(status) ? ('checkIn' in patch ? pick('checkIn') : wasWorking ? existing?.checkIn : hours.start) : undefined,
          checkOut: working(status) ? ('checkOut' in patch ? pick('checkOut') : wasWorking ? keptOut : defaultOut) : undefined,
          // For the crew a 0 set by hand is kept: without it, overtime is worked out from the times.
          otHours: !working(status) ? undefined
            : 'otHours' in patch ? (crew ? patch.otHours : patch.otHours || undefined) : existing?.otHours,
          // Checked in by the person themself, until a manager marks the day over it.
          selfMarked: 'selfMarked' in patch ? patch.selfMarked || undefined : 'status' in patch ? undefined : existing?.selfMarked,
        }
        if (index >= 0) db.attendance[index] = entry
        else db.attendance.push(entry)
      })
    },
    setHoliday(date, off) {
      store.update((db) => {
        const rest = db.settings.holidays.filter((d) => d !== date)
        db.settings.holidays = off ? [...rest, date].sort() : rest
      })
    },
  },

  consultations: {
    create(input): Consultation {
      const record: Consultation = { ...input, id: nextId('cs'), status: 'Scheduled' }
      store.update((db) => {
        db.consultations.push(record)
      })
      return record
    },
    setStatus(consultationId, status, notes) {
      store.update((db) => {
        const record = db.consultations.find((c) => c.id === consultationId)
        if (!record) return
        record.status = status
        if (notes !== undefined) record.notes = notes
      })
    },
    setPlace(consultationId, location, coords) {
      store.update((db) => patchIn(db.consultations, consultationId, { location, coords }))
    },
    postpone(consultationId, date, start, reason, by) {
      store.update((db) => {
        const record = db.consultations.find((c) => c.id === consultationId)
        if (!record) return
        record.postponements = [
          ...(record.postponements ?? []),
          { fromDate: record.date, fromStart: record.start, toDate: date, toStart: start, reason, by, at: `${today()}T${nowTime()}` },
        ]
        record.date = date
        record.start = start
      })
    },
  },

  amc: {
    create(input): MaintenanceRecord {
      const record: MaintenanceRecord = { ...input, id: nextId('m'), visits: [] }
      store.update((db) => {
        db.maintenance.push(record)
        const project = db.projects.find((p) => p.id === input.projectId)
        if (project && input.type === 'AMC') project.services = { ...project.services, amc: true }
        syncAmcForemen(db, input.projectId)
      })
      return record
    },
    update(recordId, patch) {
      store.update((db) => {
        const record = db.maintenance.find((m) => m.id === recordId)
        if (!record) return
        Object.assign(record, patch)
        syncAmcForemen(db, record.projectId)
      })
    },
    remove(recordId) {
      store.update((db) => {
        const index = db.maintenance.findIndex((m) => m.id === recordId)
        if (index < 0) return
        const [record] = db.maintenance.splice(index, 1)
        syncAmcForemen(db, record.projectId)
      })
    },
    scheduleVisit(recordId, date, teamIds, plannedFor) {
      store.update((db) => {
        const record = db.maintenance.find((m) => m.id === recordId)
        if (!record) return
        record.visits.push({ id: nextId('mv'), date, teamIds, notes: '', issues: [], photoCount: 0, done: false, plannedFor })
        syncAmcForemen(db, record.projectId)
      })
    },
    moveVisit(recordId, visitId, date, teamIds) {
      store.update((db) => {
        const record = db.maintenance.find((m) => m.id === recordId)
        const visit = record?.visits.find((v) => v.id === visitId)
        if (!record || !visit) return
        visit.plannedFor = visit.plannedFor ?? visit.date
        visit.date = date
        visit.teamIds = teamIds
        syncAmcForemen(db, record.projectId)
      })
    },
    completeVisit(recordId, visitId, report) {
      store.update((db) => {
        const visit = db.maintenance.find((m) => m.id === recordId)?.visits.find((v) => v.id === visitId)
        if (!visit) return
        visit.done = true
        Object.assign(visit, reportFields(report))
      })
    },
    recordVisit(recordId, input) {
      store.update((db) => {
        const record = db.maintenance.find((m) => m.id === recordId)
        if (!record) return
        record.visits.push({
          id: nextId('mv'), date: input.date, plannedFor: input.plannedFor, teamIds: input.teamIds,
          done: true, ...reportFields(input),
        })
        syncAmcForemen(db, record.projectId)
      })
    },
    syncForemen() {
      // Contracts made before foremen were assigned through their AMC team: assign them now.
      const projects = [...new Set(store.db.maintenance.map((m) => m.projectId))]
      const missing = projects.filter((projectId) => {
        const here = store.db.siteAssignments.filter((a) => a.projectId === projectId)
        const onTeam = amcForemen(store.db, projectId)
        return [...onTeam].some((id) => !here.some((a) => a.foremanId === id)) || here.some((a) => a.amc && !onTeam.has(a.foremanId))
      })
      if (!missing.length) return
      store.update((db) => {
        for (const projectId of missing) syncAmcForemen(db, projectId)
      })
    },
  },

  projectChat: {
    post(input): ProjectMessage {
      const message: ProjectMessage = { ...input, id: nextId('pm'), at: `${today()}T${nowTime()}` }
      store.update((db) => {
        db.projectMessages.push(message)
        // Posting counts as having read the thread.
        db.chatReads[`${input.authorId}:${input.projectId}`] = message.at
      })
      return message
    },
    edit(messageId, text) {
      store.update((db) => {
        const message = db.projectMessages.find((m) => m.id === messageId)
        if (!message || message.text === text) return
        message.text = text
        message.editedAt = `${today()}T${nowTime()}`
      })
    },
    remove(messageId) {
      store.update((db) => {
        db.projectMessages = db.projectMessages.filter((m) => m.id !== messageId)
      })
    },
    markRead(personId, projectId) {
      const key = `${personId}:${projectId}`
      const latest = store.db.projectMessages.filter((m) => m.projectId === projectId).reduce((max, m) => (m.at > max ? m.at : max), '')
      if (!latest || (store.db.chatReads[key] ?? '') >= latest) return
      store.update((db) => {
        db.chatReads[key] = latest
      })
    },
  },

  reminders: {
    create(input): Reminder {
      const record: Reminder = { ...input, id: nextId('rm') }
      store.update((db) => {
        db.reminders.push(record)
      })
      return record
    },
    update(reminderId, patch) {
      store.update((db) => patchIn(db.reminders, reminderId, patch))
    },
    remove(reminderId) {
      store.update((db) => removeFrom(db.reminders, reminderId))
    },
    setDone(reminderId, date, done) {
      store.update((db) => {
        const reminder = db.reminders.find((r) => r.id === reminderId)
        if (!reminder) return
        const rest = reminder.doneDates.filter((d) => d !== date)
        reminder.doneDates = done ? [...rest, date] : rest
      })
    },
  },

  pay: {
    create(input): PayRecord {
      const record: PayRecord = { ...input, id: nextId('pay') }
      store.update((db) => {
        db.payRecords.push(record)
      })
      return record
    },
    remove(payId) {
      store.update((db) => {
        db.payRecords = db.payRecords.filter((p) => p.id !== payId)
      })
    },
  },

  siteVisits: {
    create(visit): SiteVisit {
      const record: SiteVisit = { ...visit, id: nextId('sv') }
      store.update((db) => {
        db.siteVisits.push(record)
      })
      return record
    },
    update(visitId, patch) {
      store.update((db) => patchIn(db.siteVisits, visitId, patch))
    },
    remove(visitId) {
      store.update((db) => removeFrom(db.siteVisits, visitId))
    },
  },

  materials: {
    create(input): Material {
      const record: Material = { ...input, id: nextId('mat') }
      store.update((db) => {
        db.materials.push(record)
      })
      return record
    },
    update(materialId, patch) {
      store.update((db) => patchIn(db.materials, materialId, patch))
    },
    remove(materialId) {
      store.update((db) => removeFrom(db.materials, materialId))
    },
  },

  quotations: {
    create(input): Quotation {
      const forProject = store.db.projects.find((p) => p.id === input.projectId)
      // An enquiry's ENQ code is only a placeholder until the lead is won, so its
      // documents take the year instead (SC-2026-03), and keep that number after.
      const code = forProject?.enquiry ? undefined : forProject?.code
      const record: Quotation = { ...input, id: nextId('q'), number: nextDocNumber(input.kind, code, input.date, store.db.quotations) }
      store.update((db) => {
        db.quotations.unshift(record)
        // A scope or quotation being prepared for a lead moves it to that stage of the board.
        const project = db.projects.find((p) => p.id === input.projectId)
        if (project?.leadId && project.enquiry) {
          const lead = db.leads.find((l) => l.id === project.leadId)
          if (input.kind === 'Scope') advanceLead(lead, 'Scope')
          if (input.kind === 'Quotation') advanceLead(lead, 'Quotation')
        }
      })
      return record
    },
    update(quotationId, patch, by) {
      store.update((db) => {
        const quote = db.quotations.find((q) => q.id === quotationId)
        if (!quote) return
        const statusBefore = quote.status
        Object.assign(quote, patch)
        if (!by || !patch.status || patch.status === statusBefore) return
        const project = db.projects.find((p) => p.id === quote.projectId)
        if (!project) return
        // The document going out, or being accepted, is a step on the project's checklist…
        const steps = CHECKLIST_ON_STATUS[quote.kind][patch.status] ?? []
        if (steps.length) {
          const checklist = { ...project.checklist }
          for (const step of steps) if (!checklist[step]?.done) checklist[step] = { done: true, by, on: today() }
          project.checklist = checklist
        }
        // …and on its Workflow tab, which tells whoever acts next.
        const applies = new Set(workflowFor(project).map((s) => s.key))
        for (const key of WORKFLOW_ON_STATUS[quote.kind][patch.status] ?? []) {
          if (applies.has(key) && !project.workflow?.[key]?.done) tickStep(db, project, key, by)
        }
        // On a lead's enquiry, the client accepting the scope or quotation wins the lead.
        if (project.leadId && project.enquiry) {
          const lead = db.leads.find((l) => l.id === project.leadId)
          // A document going out marks the lead's scope or quotation as sent, too.
          if (patch.status === 'Sent' && quote.kind === 'Scope') {
            advanceLead(lead, 'Scope')
            if (lead && !lead.scopeSent) lead.scopeSent = today()
          }
          if (patch.status === 'Sent' && quote.kind === 'Quotation') {
            advanceLead(lead, 'Quotation')
            if (lead && !lead.quotationSent) lead.quotationSent = today()
          }
          if (patch.status === 'Accepted' && quote.kind !== 'BOQ') winLead(db, project.leadId, by)
        }
      })
    },
    remove(quotationId) {
      store.update((db) => removeFrom(db.quotations, quotationId))
    },
  },

  tasks: {
    setStatus(taskId, status, by, note) {
      store.update((db) => {
        const task = db.tasks.find((t) => t.id === taskId)
        if (task) changeStatus(db, task, status, by, note)
      })
    },
    create(input, by): Task {
      const record: Task = {
        ...input,
        id: nextId('t'),
        assignedById: input.assignedById ?? by,
        ...(input.status === 'Done' ? { doneOn: today(), doneBy: by } : { doneNote: undefined }),
      }
      store.update((db) => {
        db.tasks.push(record)
        log(db, {
          projectId: record.projectId, taskId: record.id, kind: 'task-created', byId: by, title: record.title,
          toId: record.assigneeId, detail: `Due ${formatDate(record.dueDate)} · ${record.priority} priority`,
        })
        notifyTask(db, record, by, false)
      })
      return record
    },
    update(taskId, patch, by) {
      store.update((db) => {
        const task = db.tasks.find((t) => t.id === taskId)
        if (!task) return
        const { status, doneNote, assigneeId, ...rest } = patch
        Object.assign(task, rest)
        // A new assignee is a hand-over, and goes into the project history.
        const handedOver = Boolean(assigneeId && assigneeId !== task.assigneeId)
        if (assigneeId && handedOver) {
          log(db, { projectId: task.projectId, taskId, kind: 'task-reassigned', byId: by, title: task.title, fromId: task.assigneeId, toId: assigneeId })
          task.assigneeId = assigneeId
          task.assignedById = by
        }
        if (status) changeStatus(db, task, status, by, doneNote)
        if (handedOver) notifyTask(db, task, by, true)
      })
    },
    reassign(taskId, toId, by, reason) {
      store.update((db) => {
        const task = db.tasks.find((t) => t.id === taskId)
        if (!task || task.assigneeId === toId) return
        log(db, {
          projectId: task.projectId, taskId, kind: 'task-reassigned', byId: by, title: task.title,
          fromId: task.assigneeId, toId, detail: reason?.trim() || undefined,
        })
        task.assigneeId = toId
        task.assignedById = by
        notifyTask(db, task, by, true, reason)
      })
    },
    remove(taskId, by) {
      store.update((db) => {
        const task = db.tasks.find((t) => t.id === taskId)
        if (!task) return
        log(db, { projectId: task.projectId, taskId, kind: 'task-deleted', byId: by, title: task.title, fromId: task.assigneeId })
        removeFrom(db.tasks, taskId)
        db.comments = db.comments.filter((c) => !(c.subject === 'task' && c.subjectId === taskId))
      })
    },
  },

  issues: {
    resolve(issueId) {
      store.update((db) => {
        const issue = db.issues.find((i) => i.id === issueId)
        if (issue) issue.status = 'Resolved'
      })
    },
  },

  settings: {
    save(next: Settings) {
      store.update((db) => {
        // Days up to yesterday keep the overtime rule they had.
        db.settings = { ...next, otPast: pastRulesAfter(db.settings, next, today()) }
      })
    },
  },

}

export type { Lead }
