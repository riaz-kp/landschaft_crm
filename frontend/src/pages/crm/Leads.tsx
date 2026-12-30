import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { usePermissions } from '../../state/permissions'
import { formatDate } from '../../domain/format'
import { LEAD_SOURCES, LEAD_STATUSES, type LatLng, type Lead, type LeadStatus, type Project } from '../../domain/types'
import { KIND_TITLE } from '../../domain/quotation'
import { projectType } from '../../domain/progress'
import {
  PageHeader, Section, Table, EmptyState, Badge, Pills, SearchInput, Toolbar, RowActions, ConfirmDialog,
  Modal, Field, FormError, StatTile, Drawer,
} from '../../components/ui'
import { Icon } from '../../components/Icon'
import { ContactNumbers, PhoneWhatsAppFields } from '../../components/ContactFields'
import { SearchSelect } from '../../components/SearchSelect'
import { employeeOptions } from '../../components/pickerOptions'
import { useSort } from '../../components/SortControl'
import { PinField } from '../../components/PinField'
import { PhaseComments } from '../../components/PhaseComments'
import { directionsUrl, isShortMapLink, parseMapLink, placeLink, placeSearchUrl } from '../../components/mapLinks'
import { useCreateQuote, useQuoteAccess, viewPath } from '../quotations/access'

const STATUSES = LEAD_STATUSES
const SOURCES = LEAD_SOURCES

const STATUS_DOT: Record<LeadStatus, string> = {
  New: 'bg-sky-500', Contacted: 'bg-stone-400', 'Site Visit': 'bg-amber-500', Scope: 'bg-violet-500', Quotation: 'bg-clay-500', Won: 'bg-brand-500', Lost: 'bg-red-400',
}

/** "Architect Firm · Studio Laterite": the source, and who sent the lead when known. */
const sourceText = (lead: Lead) => (lead.sourceDetail ? `${lead.source} · ${lead.sourceDetail}` : lead.source)

/** The site on a map: the link the client sent, the pin, or a search for the place name. */
function mapLink(lead: Lead): string | undefined {
  if (lead.siteLink) return lead.siteLink
  if (lead.coords) return placeLink(lead.coords)
  return lead.location ? placeSearchUrl(lead.location) : undefined
}

/** What deleting a lead takes with it: unconfirmed enquiry projects and their documents. */
function enquiriesOf(db: ReturnType<typeof useDb>, leadId: string) {
  const projects = db.projects.filter((p) => p.leadId === leadId && p.enquiry)
  const ids = new Set(projects.map((p) => p.id))
  return { projects, docs: db.quotations.filter((q) => ids.has(q.projectId)) }
}

type LeadView = 'list' | 'board'
const VIEW_KEY = 'landschaft-leads-view'

function storedView(): LeadView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list'
  } catch {
    return 'list'
  }
}

/** Leads → Clients → Site Visits is the first of the five connected systems. */
export function Leads() {
  const db = useDb()
  const { user } = useSession()
  const { can } = usePermissions()
  const [filter, setFilter] = useState<LeadStatus | 'All'>('All')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Lead | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Lead | null>(null)
  // The lead open in the reading panel on the right.
  const [viewing, setViewing] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  // List or board, remembered in this browser.
  const [view, setViewState] = useState<LeadView>(storedView)
  const setView = (v: LeadView) => {
    setViewState(v)
    try { localStorage.setItem(VIEW_KEY, v) } catch { /* private mode */ }
  }

  // The header search and notifications link to ?open=<lead id>: the lead opens in the panel.
  const openId = params.get('open')
  useEffect(() => {
    if (!openId) return
    if (db.leads.some((l) => l.id === openId)) setViewing(openId)
    setParams({}, { replace: true })
  }, [openId])

  const ownerName = (id: string) => db.employees.find((e) => e.id === id)?.name ?? '—'
  const { sort, control: sortControl } = useSort<Lead>('leads', [
    { key: 'recent', label: 'Newest first', value: (l) => l.createdAt, dir: 'desc' },
    { key: 'name', label: 'Name', value: (l) => l.name },
    { key: 'status', label: 'Status', value: (l) => STATUSES.indexOf(l.status) },
    { key: 'source', label: 'Source', value: (l) => sourceText(l) },
    { key: 'location', label: 'Location', value: (l) => l.location },
    { key: 'owner', label: 'Attendee', value: (l) => ownerName(l.ownerId) },
  ])
  const q = query.trim().toLowerCase()
  const leads = sort(db.leads.filter((l) =>
    (view === 'board' || filter === 'All' || l.status === filter)
    && (!q || [l.name, l.phone, l.whatsapp ?? '', l.location, l.requirement, l.email ?? '', l.sourceDetail ?? ''].some((v) => v.toLowerCase().includes(q)))))
  const open = db.leads.filter((l) => !['Won', 'Lost'].includes(l.status))
  const won = db.leads.filter((l) => l.status === 'Won').length
  const decided = db.leads.filter((l) => ['Won', 'Lost'].includes(l.status)).length

  return (
    <div>
      <PageHeader
        title="Leads"
        subtitle="Enquiries from first contact through to a won or lost decision."
        actions={can('CRM', 'create') && (
          <button onClick={() => setEditing('new')} className="btn-primary"><Icon name="plus" className="h-4 w-4" /> New lead</button>
        )}
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Open Leads" value={open.length} icon="users" tone="blue" />
        <StatTile label="Awaiting Site Visit" value={db.leads.filter((l) => l.status === 'Site Visit').length} icon="pin" tone="amber" />
        <StatTile
          label="Scope / Quotation" value={db.leads.filter((l) => l.status === 'Scope' || l.status === 'Quotation').length}
          sub={`${db.leads.filter((l) => l.status === 'Scope').length} scope · ${db.leads.filter((l) => l.status === 'Quotation').length} quotation`}
          icon="doc" tone="clay"
        />
        <StatTile label="Win Rate" value={decided ? `${Math.round((won / decided) * 100)}%` : '—'} sub={`${won} won of ${decided} decided`} icon="chart" tone="green" />
      </div>

      <Toolbar>
        {view === 'list' ? (
          <Pills<LeadStatus | 'All'>
            active={filter}
            onChange={setFilter}
            options={(['All', ...STATUSES] as const).map((s) => ({
              key: s, label: s, count: s === 'All' ? db.leads.length : db.leads.filter((l) => l.status === s).length,
            }))}
          />
        ) : null}
        <div className="sm:hidden">{sortControl}</div>
        <div className="flex items-center gap-2 lg:ml-auto">
          <SearchInput value={query} onChange={setQuery} placeholder="Search leads…" className="min-w-0 flex-1 lg:w-52 lg:flex-none xl:w-72" />
          <div className="hidden sm:block">{sortControl}</div>
          <div className="flex shrink-0 gap-1 rounded-xl bg-stone-100 p-1" role="group" aria-label="View">
            {([['list', 'List', 'list'], ['board', 'Board', 'board']] as const).map(([key, label, icon]) => (
              <button
                key={key} type="button" onClick={() => setView(key)} aria-pressed={view === key} title={`${label} view`}
                className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition sm:text-sm ${
                  view === key ? 'bg-white text-brand-800 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                }`}
              >
                <Icon name={icon} className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>
        </div>
      </Toolbar>

      {view === 'board' ? (
        <>
        <p className="mb-2 text-xs text-stone-400">Drag a card to move it along; click it to open.</p>
        <LeadBoard leads={leads} canEdit={can('CRM', 'edit')} canCreateClient={can('CRM', 'create')} onOpen={(lead) => setViewing(lead.id)} />
        </>
      ) : (
      <Section>
        {leads.length === 0 ? (
          <EmptyState title="No leads match." icon="users" />
        ) : (
          <Table head={['Lead', 'Location', 'Source', 'Requirement', 'Attendee', 'Status', '', '']}>
            {leads.map((lead) => (
              <tr key={lead.id} className="row-hover">
                <td className="td">
                  <button onClick={() => setViewing(lead.id)} className="text-left font-medium text-stone-900 hover:text-brand-700">
                    {lead.name}
                  </button>
                  <span className="mt-0.5 block text-xs text-stone-500"><ContactNumbers phone={lead.phone} whatsapp={lead.whatsapp} /></span>
                  <span className="block text-xs text-stone-400">Since {formatDate(lead.createdAt)}</span>
                </td>
                <td className="td">
                  {lead.location || <span className="text-stone-400">—</span>}
                  {(lead.siteLink || lead.coords) && (
                    <a href={mapLink(lead)} target="_blank" rel="noreferrer" className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-brand-700 hover:text-brand-800">
                      <Icon name="pin" className="h-3 w-3" /> Map
                    </a>
                  )}
                </td>
                <td className="td">
                  <Badge tone="stone">{lead.source}</Badge>
                  {lead.sourceDetail && <span className="mt-0.5 block max-w-[10rem] truncate text-xs text-stone-500" title={lead.sourceDetail}>{lead.sourceDetail}</span>}
                </td>
                <td className="td max-w-xs truncate" title={lead.requirement}>{lead.requirement}</td>
                <td className="td whitespace-nowrap">{ownerName(lead.ownerId)}</td>
                <td className="td">
                  <select
                    value={lead.status}
                    disabled={!can('CRM', 'edit')}
                    onChange={(e) => api.leads.setStatus(lead.id, e.target.value as LeadStatus, user.id)}
                    className="input w-32 py-1 text-xs"
                    aria-label={`Status for ${lead.name}`}
                  >
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <SentFlags lead={lead} canEdit={can('CRM', 'edit')} className="mt-1.5" />
                </td>
                <td className="td">
                  {lead.clientId ? (
                    <Link to={`/crm/clients/${lead.clientId}`} className="text-xs font-semibold text-brand-700 hover:text-brand-800">View client</Link>
                  ) : lead.status === 'Won' && can('CRM', 'create') ? (
                    <button onClick={() => api.leads.convert(lead.id, user.id)} className="btn-secondary whitespace-nowrap py-1 text-xs">Create client</button>
                  ) : null}
                </td>
                <td className="td">
                  <RowActions
                    onEdit={can('CRM', 'edit') ? () => setEditing(lead) : undefined}
                    onDelete={can('CRM', 'delete') ? () => setDeleting(lead) : undefined}
                  />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Section>
      )}

      {viewing && (
        <LeadDrawer
          leadId={viewing}
          canEdit={can('CRM', 'edit')}
          canCreateClient={can('CRM', 'create')}
          canDelete={can('CRM', 'delete')}
          onEdit={(lead) => { setViewing(null); setEditing(lead) }}
          onDelete={(lead) => setDeleting(lead)}
          onClose={() => setViewing(null)}
        />
      )}
      {editing && <LeadFormModal lead={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
      {deleting && (
        <ConfirmDialog
          title={`Delete lead “${deleting.name}”?`}
          onClose={() => setDeleting(null)}
          onConfirm={() => { api.leads.remove(deleting.id); if (viewing === deleting.id) setViewing(null) }}
          message={(() => {
            const { projects, docs } = enquiriesOf(db, deleting.id)
            return <>
              The enquiry, its comments and any site visits booked against it are removed.
              {projects.length > 0 && <> So {projects.length === 1 ? 'is the enquiry project' : `are its ${projects.length} enquiry projects`} opened for it{docs.length > 0 && <>, with {docs.length} scope / quotation document{docs.length === 1 ? '' : 's'}</>}.</>}
              {deleting.clientId && ' The client record created from it stays, and so do confirmed projects.'}
            </>
          })()}
        />
      )}
    </div>
  )
}

/**
 * A lead opened from the list or the board: read it in a panel on the right,
 * move its status there, comment at each stage, start its scope or quotation,
 * and open the full form with Edit.
 */
function LeadDrawer({
  leadId, canEdit, canCreateClient, canDelete, onEdit, onDelete, onClose,
}: {
  leadId: string; canEdit: boolean; canCreateClient: boolean; canDelete: boolean
  onEdit: (lead: Lead) => void; onDelete: (lead: Lead) => void; onClose: () => void
}) {
  const db = useDb()
  const { user } = useSession()
  const lead = db.leads.find((l) => l.id === leadId)
  if (!lead) return null
  const owner = db.employees.find((e) => e.id === lead.ownerId)
  const visits = db.siteVisits.filter((v) => v.leadId === lead.id).sort((a, b) => b.date.localeCompare(a.date))
  const map = mapLink(lead)

  const row = (label: string, value: ReactNode) => (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-xs font-semibold uppercase tracking-wider text-stone-400">{label}</dt>
      <dd className="min-w-0 text-right text-sm text-stone-800">{value}</dd>
    </div>
  )

  return (
    <Drawer
      title={lead.name}
      subtitle={<>Lead since {formatDate(lead.createdAt)}</>}
      onClose={onClose}
      footer={<>
        {canDelete && (
          <button onClick={() => onDelete(lead)} className="btn-icon mr-auto text-stone-400 hover:text-red-600" title="Delete lead" aria-label="Delete lead">
            <Icon name="trash" className="h-4 w-4" />
          </button>
        )}
        {lead.clientId ? (
          <Link to={`/crm/clients/${lead.clientId}`} onClick={onClose} className="btn-secondary">View client</Link>
        ) : lead.status === 'Won' && canCreateClient ? (
          <button onClick={() => api.leads.convert(lead.id, user.id)} className="btn-secondary">Create client</button>
        ) : null}
        {canEdit && <button onClick={() => onEdit(lead)} className="btn-primary"><Icon name="edit" className="h-4 w-4" /> Edit</button>}
      </>}
    >
      <div className="space-y-6">
        <div>
          <p className="label mb-2">Status</p>
          <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Status">
            {STATUSES.map((status) => (
              <button
                key={status} type="button" role="radio" aria-checked={lead.status === status}
                disabled={!canEdit}
                onClick={() => status !== lead.status && api.leads.setStatus(lead.id, status, user.id)}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-1.5 py-2 text-xs font-semibold transition disabled:cursor-default ${
                  lead.status === status ? 'bg-stone-900 text-white shadow-sm' : 'border border-stone-200 bg-white text-stone-600 enabled:hover:bg-stone-50'
                }`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} /> <span className="truncate">{status}</span>
              </button>
            ))}
          </div>
          <SentFlags lead={lead} canEdit={canEdit} className="mt-2.5" />
        </div>

        <dl className="divide-y divide-stone-100 border-y border-stone-100">
          {row('Phone', lead.phone || lead.whatsapp ? <ContactNumbers phone={lead.phone} whatsapp={lead.whatsapp} /> : <span className="text-stone-400">Not given</span>)}
          {lead.email && row('Email', <a href={`mailto:${lead.email}`} className="hover:text-brand-700">{lead.email}</a>)}
          {row('Site location', (
            <span className="flex flex-col items-end gap-1">
              <span>{lead.location || <span className="text-stone-400">Not given</span>}</span>
              {map && (
                <span className="flex gap-3 text-xs font-semibold">
                  <a href={map} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-brand-700 hover:text-brand-800">
                    <Icon name="pin" className="h-3.5 w-3.5" /> {lead.siteLink ? 'Location link' : lead.coords ? 'Open map' : 'Find on map'}
                  </a>
                  {(lead.coords || lead.location) && (
                    <a href={directionsUrl(lead.coords ?? lead.location)} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-brand-700 hover:text-brand-800">
                      <Icon name="map" className="h-3.5 w-3.5" /> Directions
                    </a>
                  )}
                </span>
              )}
            </span>
          ))}
          {row('Source', <span className="flex flex-col items-end gap-0.5"><Badge tone="stone">{lead.source}</Badge>{lead.sourceDetail && <span className="text-xs text-stone-500">{lead.sourceDetail}</span>}</span>)}
          {row('Attendee', owner?.name ?? '—')}
        </dl>

        <div>
          <p className="label mb-1">Requirement</p>
          <p className="whitespace-pre-line text-sm text-stone-700">{lead.requirement || <span className="text-stone-400">Not written yet.</span>}</p>
        </div>

        {lead.notes && (
          <div>
            <p className="label mb-1">Notes</p>
            <p className="whitespace-pre-line text-sm text-stone-700">{lead.notes}</p>
          </div>
        )}

        <LeadDocuments lead={lead} onClose={onClose} />

        {visits.length > 0 && (
          <div>
            <p className="label mb-2">Site visits</p>
            <ul className="space-y-1.5">
              {visits.map((v) => (
                <li key={v.id}>
                  <Link to="/consultations/site-visits" onClick={onClose} className="flex items-center justify-between gap-3 rounded-lg bg-stone-50 px-3 py-2 text-sm hover:bg-stone-100">
                    <span className="min-w-0 truncate text-stone-700">{formatDate(v.date)} · {v.location}</span>
                    <Badge tone={v.status === 'Completed' ? 'green' : v.status === 'Cancelled' ? 'stone' : 'amber'}>{v.status}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="label mb-2">Comments</p>
          <PhaseComments
            subject="lead" subjectId={lead.id} phases={STATUSES} current={lead.status}
            placeholder={`What happened at ${lead.status}?`}
          />
        </div>
      </div>
    </Drawer>
  )
}

const DOC_TONE = { Draft: 'stone', Sent: 'blue', Accepted: 'green', Rejected: 'red' } as const

/**
 * The lead's scope (for design) and quotation (for execution). Each is made on
 * an enquiry project opened for the lead, kept out of Projects until the lead
 * is won; the lead can still be lost after either is sent.
 */
function LeadDocuments({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const db = useDb()
  const access = useQuoteAccess()
  const createQuote = useCreateQuote()
  const [opening, setOpening] = useState<'Scope' | 'Quotation' | null>(null)
  const projects = db.projects.filter((p) => p.leadId === lead.id)
  const canScope = access.canCreate('Scope')
  const canQuote = access.canCreate('Quotation')
  const closed = lead.status === 'Lost'

  /** A scope goes on the lead's design enquiry, a quotation on its execution one; one is opened if there is none. */
  const start = (kind: 'Scope' | 'Quotation') => {
    const fits = (p: Project) => p.enquiry && (kind === 'Scope' ? p.services.design : p.services.execution)
    const existing = projects.find(fits)
    if (existing) createQuote(kind, existing)
    else setOpening(kind)
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="label">Scope &amp; quotation</p>
        {!closed && (canScope || canQuote) && (
          <div className="flex gap-1.5">
            {canScope && <button type="button" onClick={() => start('Scope')} className="btn-secondary py-1 text-xs"><Icon name="plus" className="h-3.5 w-3.5" /> Scope</button>}
            {canQuote && <button type="button" onClick={() => start('Quotation')} className="btn-secondary py-1 text-xs"><Icon name="plus" className="h-3.5 w-3.5" /> Quotation</button>}
          </div>
        )}
      </div>
      {projects.length === 0 ? (
        <p className="rounded-xl border border-dashed border-stone-200 px-3 py-3 text-xs text-stone-500">
          {closed
            ? 'No scope or quotation was made for this lead.'
            : canScope || canQuote
              ? 'A scope for design work, or a quotation for execution. It shows in Projects only once the lead is won.'
              : 'Design makes the scope and execution the quotation; ask them to start one.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {projects.map((project) => {
            const docs = db.quotations.filter((q) => q.projectId === project.id && access.canSee(q.kind)).sort((a, b) => b.date.localeCompare(a.date))
            return (
              <li key={project.id} className="rounded-xl border border-stone-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <Link to={`/projects/${project.id}`} onClick={onClose} className="min-w-0 text-sm font-medium text-stone-900 hover:text-brand-700">
                    <span className="block truncate">{project.name}</span>
                    <span className="block text-xs font-normal text-stone-500">{project.code} · {projectType(project)}</span>
                  </Link>
                  <Badge tone={project.enquiry ? 'amber' : 'green'}>{project.enquiry ? 'Enquiry' : 'Confirmed'}</Badge>
                </div>
                {docs.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {docs.map((q) => (
                      <li key={q.id}>
                        <Link to={viewPath(q)} onClick={onClose} className="flex items-center justify-between gap-2 rounded-lg bg-stone-50 px-2.5 py-1.5 text-xs hover:bg-stone-100">
                          <span className="min-w-0 truncate text-stone-700">
                            <span className="font-semibold">{q.kind === 'Scope' ? 'Scope' : q.kind}</span> {q.number} · {formatDate(q.date)}
                          </span>
                          <Badge tone={DOC_TONE[q.status]}>{q.status}</Badge>
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-stone-400">No document yet.</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {opening && <EnquiryModal lead={lead} kind={opening} onClose={() => setOpening(null)} />}
    </div>
  )
}

/** Opens the enquiry project a lead's first scope or quotation goes on, then the new document. */
function EnquiryModal({ lead, kind, onClose }: { lead: Lead; kind: 'Scope' | 'Quotation'; onClose: () => void }) {
  const db = useDb()
  const { user } = useSession()
  const createQuote = useCreateQuote()
  const managers = db.employees.filter((e) =>
    (kind === 'Scope' ? ['design_director', 'design_pm'] : ['execution_head', 'execution_pm']).includes(e.role))
  const [form, setForm] = useState({
    name: lead.name,
    design: kind === 'Scope',
    execution: kind === 'Quotation',
    amc: false,
    siteLocation: lead.location,
    projectManagerId: managers.find((e) => e.id === user.id)?.id ?? managers[0]?.id ?? user.id,
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setError(null) }

  const create = () => {
    if (!form.name.trim()) return setError('Give the project a name.')
    if (kind === 'Scope' && !form.design) return setError('A scope is for design work: keep Design ticked.')
    if (kind === 'Quotation' && !form.execution) return setError('A quotation is for execution: keep Execution ticked.')
    const project = api.leads.openEnquiry(lead.id, {
      name: form.name.trim(),
      services: { design: form.design, execution: form.execution, amc: form.amc },
      siteLocation: form.siteLocation.trim(),
      siteCoords: lead.coords,
      projectManagerId: form.projectManagerId,
    }, user.id)
    createQuote(kind, project)
    onClose()
  }

  return (
    <Modal
      title={`New ${KIND_TITLE[kind].toLowerCase()} for ${lead.name}`}
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Cancel</button>
        <button onClick={create} className="btn-primary">Create {kind === 'Scope' ? 'scope' : 'quotation'}</button>
      </>}
    >
      <div className="space-y-4">
        <p className="rounded-xl bg-stone-50 px-3 py-2.5 text-sm text-stone-600">
          The {kind === 'Scope' ? 'scope' : 'quotation'} is made on a project for this enquiry. It stays out of Projects, the
          dashboards and the reports until the lead is won — mark the lead Won, or the client accepts the document. If the lead is lost, it goes no further.
        </p>
        <Field label="Project name" required>
          <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
        </Field>
        <div>
          <p className="label mb-1.5">Services</p>
          <div className="flex flex-wrap gap-4 text-sm">
            {(['design', 'execution', 'amc'] as const).map((key) => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" checked={form[key]} onChange={(e) => set({ [key]: e.target.checked })} className="accent-brand-600" />
                {key === 'amc' ? 'AMC' : key === 'design' ? 'Design' : 'Execution'}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-stone-500">
            {form.design && form.execution
              ? 'Design and execution: the scope first, then the BOQ at the end of the design, then the quotation.'
              : form.design ? 'Design only: a scope, and the BOQ at the end of the design.' : 'Execution only: a quotation.'}
          </p>
        </div>
        <Field label="Site location">
          <input className="input" value={form.siteLocation} onChange={(e) => set({ siteLocation: e.target.value })} />
        </Field>
        <Field label="Project manager">
          <SearchSelect
            value={form.projectManagerId}
            onChange={(projectManagerId) => set({ projectManagerId })}
            options={employeeOptions(managers.length ? managers : db.employees.filter((e) => e.role !== 'foreman'))}
            searchPlaceholder="Search people"
            title="Project manager"
          />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  )
}

/**
 * The leads as a column per status, from New to Won and Lost. A card is
 * dragged between columns with a mouse; on a phone the columns scroll sideways
 * and each card carries a "move to" picker instead.
 */
function LeadBoard({
  leads, canEdit, canCreateClient, onOpen,
}: { leads: Lead[]; canEdit: boolean; canCreateClient: boolean; onOpen: (lead: Lead) => void }) {
  const db = useDb()
  const { user } = useSession()
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<LeadStatus | null>(null)
  const ownerName = (id: string) => db.employees.find((e) => e.id === id)?.name.split(' ')[0] ?? '—'

  return (
    // Seven columns side by side on a wide screen; narrower, they scroll sideways.
    <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6 lg:mx-0 lg:snap-none lg:px-0 2xl:grid 2xl:grid-cols-7 2xl:overflow-visible">
      {STATUSES.map((status) => {
        const cards = leads.filter((l) => l.status === status)
        return (
          <div
            key={status}
            onDragOver={(e) => { if (canEdit) { e.preventDefault(); setOver(status) } }}
            onDragLeave={() => setOver((o) => (o === status ? null : o))}
            onDrop={(e) => {
              e.preventDefault()
              const lead = leads.find((l) => l.id === dragging)
              if (lead && lead.status !== status) api.leads.setStatus(lead.id, status, user.id)
              setDragging(null)
              setOver(null)
            }}
            className={`w-[78%] max-w-xs shrink-0 snap-start rounded-2xl p-3 transition sm:w-64 2xl:w-auto 2xl:max-w-none 2xl:min-w-0 ${
              over === status ? 'bg-brand-100/70 ring-2 ring-brand-400' : 'bg-stone-200/50'
            }`}
          >
            <h2 className="mb-3 flex items-center justify-between gap-2 px-1 text-sm font-bold text-stone-700">
              <span className="flex min-w-0 items-center gap-2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[status]}`} /> <span className="truncate">{status}</span>
              </span>
              <span className="rounded-full bg-white px-2 py-0.5 text-xs tabular-nums text-stone-500">{cards.length}</span>
            </h2>
            <div className="min-h-24 space-y-2">
              {cards.map((lead) => (
                <article
                  key={lead.id}
                  draggable={canEdit}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', lead.id)
                    e.dataTransfer.effectAllowed = 'move'
                    setDragging(lead.id)
                  }}
                  onDragEnd={() => { setDragging(null); setOver(null) }}
                  onClick={() => onOpen(lead)}
                  className={`cursor-pointer rounded-xl border border-stone-200 bg-white p-3 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${
                    dragging === lead.id ? 'opacity-40' : ''
                  }`}
                >
                  <p className="text-sm font-medium text-stone-900">{lead.name}</p>
                  {lead.location && <p className="mt-0.5 truncate text-xs text-stone-500">{lead.location}</p>}
                  {lead.requirement && <p className="mt-1.5 line-clamp-2 text-xs text-stone-600">{lead.requirement}</p>}
                  <SentFlags lead={lead} canEdit={canEdit} className="mt-2" />
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-stone-500">
                    <span className="min-w-0 truncate" title={sourceText(lead)}><Badge tone="stone">{lead.source}</Badge></span>
                    <span className="truncate">{ownerName(lead.ownerId)}</span>
                  </div>
                  {lead.phone && <p className="mt-1.5 truncate text-xs tabular-nums text-stone-400">{lead.phone}</p>}
                  {lead.clientId ? (
                    <Link
                      to={`/crm/clients/${lead.clientId}`} onClick={(e) => e.stopPropagation()}
                      className="mt-2 inline-block text-xs font-semibold text-brand-700 hover:text-brand-800"
                    >
                      View client
                    </Link>
                  ) : lead.status === 'Won' && canCreateClient ? (
                    <button
                      type="button" onClick={(e) => { e.stopPropagation(); api.leads.convert(lead.id, user.id) }}
                      className="btn-secondary mt-2 w-full py-1 text-xs"
                    >
                      Create client
                    </button>
                  ) : null}
                  {canEdit && (
                    <select
                      value={lead.status}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => api.leads.setStatus(lead.id, e.target.value as LeadStatus, user.id)}
                      className="input mt-2.5 py-1 text-xs lg:hidden"
                      aria-label={`Move ${lead.name} to`}
                    >
                      {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  )}
                </article>
              ))}
              {cards.length === 0 && (
                <p className="rounded-xl border-2 border-dashed border-stone-300/70 px-1 py-6 text-center text-xs text-stone-400">
                  {dragging ? 'Drop here' : 'Nothing here'}
                </p>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Whether the lead's scope and quotation have gone to the client. A lead in the
 * Scope or Quotation column always shows that stage's flag; the other shows once
 * it has been sent. Tapping one marks it sent (today) or not sent.
 */
function SentFlags({ lead, canEdit, className = '' }: { lead: Lead; canEdit: boolean; className?: string }) {
  const { user } = useSession()
  const kinds = (['Scope', 'Quotation'] as const).filter((kind) =>
    lead.status === kind || (kind === 'Scope' ? lead.scopeSent : lead.quotationSent))
  if (!kinds.length) return null
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {kinds.map((kind) => {
        const sent = kind === 'Scope' ? lead.scopeSent : lead.quotationSent
        const label = sent ? `${kind} sent · ${formatDate(sent)}` : `${kind} not sent`
        const look = sent
          ? 'border-brand-200 bg-brand-50 text-brand-800'
          : 'border-amber-200 bg-amber-50 text-amber-800'
        const body = <><Icon name={sent ? 'check' : 'clock'} className="h-3 w-3 shrink-0" /> <span className="truncate">{label}</span></>
        return canEdit ? (
          <button
            key={kind} type="button"
            onClick={(e) => { e.stopPropagation(); api.leads.setSent(lead.id, kind, !sent, user.id) }}
            title={sent ? `Mark the ${kind.toLowerCase()} as not sent` : `Mark the ${kind.toLowerCase()} as sent today`}
            className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition hover:brightness-95 ${look}`}
          >
            {body}
          </button>
        ) : (
          <span key={kind} className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${look}`}>{body}</span>
        )
      })}
    </div>
  )
}

/** Sources that come from someone: who, asked for on the form. */
const SOURCE_DETAIL: Partial<Record<Lead['source'], { label: string; placeholder: string }>> = {
  'Architect Firm': { label: 'Architect firm', placeholder: 'e.g. Studio Laterite, Kozhikode' },
  Referral: { label: 'Referred by', placeholder: 'e.g. ABC Holdings' },
}

/** Under the location link: whether it gave a pin. */
function linkHint(link: string, coords?: LatLng): string {
  if (!link.trim()) return 'Opened from the lead as it is. A full Google Maps link also pins the site below.'
  if (isShortMapLink(link)) return coords ? 'Kept as sent; the site is pinned below.' : 'Kept as sent and opened from the lead. A short link cannot be read for a pin, so pin the site below if you want it on the map.'
  const parsed = parseMapLink(link)
  return parsed && 'coords' in parsed ? 'Pinned from the link.' : 'Kept as sent and opened from the lead.'
}

function LeadFormModal({ lead, onClose }: { lead?: Lead; onClose: () => void }) {
  const db = useDb()
  const { user } = useSession()
  const [form, setForm] = useState({
    name: lead?.name ?? '',
    phone: lead?.phone ?? '',
    whatsapp: lead?.whatsapp ?? '',
    email: lead?.email ?? '',
    location: lead?.location ?? '',
    coords: lead?.coords as LatLng | undefined,
    siteLink: lead?.siteLink ?? '',
    source: lead?.source ?? ('Instagram' as Lead['source']),
    sourceDetail: lead?.sourceDetail ?? '',
    status: lead?.status ?? ('New' as LeadStatus),
    ownerId: lead?.ownerId ?? (['marketing', 'ceo'].includes(user.role) ? user.id : db.employees.find((e) => e.role === 'marketing')?.id ?? user.id),
    requirement: lead?.requirement ?? '',
    notes: lead?.notes ?? '',
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setError(null) }

  const save = () => {
    if (!form.name.trim()) return setError('Enter the lead’s name.')
    const values = {
      name: form.name.trim(),
      phone: form.phone.trim(),
      // An empty WhatsApp means the box was unticked and left blank — fall back to the phone.
      whatsapp: form.whatsapp.trim() || form.phone.trim(),
      email: form.email.trim() || undefined,
      location: form.location.trim(),
      coords: form.coords,
      siteLink: form.siteLink.trim() || undefined,
      source: form.source,
      sourceDetail: SOURCE_DETAIL[form.source] ? form.sourceDetail.trim() || undefined : undefined,
      status: form.status,
      ownerId: form.ownerId,
      requirement: form.requirement.trim(),
      notes: form.notes.trim() || undefined,
    }
    if (lead) {
      const { status, ...rest } = values
      api.leads.update(lead.id, rest)
      // Through setStatus, so Won confirms the lead's enquiry projects.
      if (status !== lead.status) api.leads.setStatus(lead.id, status, user.id)
    } else {
      const created = api.leads.create({ ...values, status: values.status === 'Won' ? 'New' : values.status })
      if (values.status === 'Won') api.leads.setStatus(created.id, 'Won', user.id)
    }
    onClose()
  }

  return (
    <Modal
      title={lead ? `Edit lead — ${lead.name}` : 'New lead'}
      size="lg"
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Cancel</button>
        <button onClick={save} className="btn-primary">{lead ? 'Save changes' : 'Add lead'}</button>
      </>}
    >
      <div className="space-y-4">
        <Field label="Name" required>
          <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
        </Field>
        <PhoneWhatsAppFields
          phone={form.phone}
          whatsapp={form.whatsapp}
          onChange={(numbers) => set(numbers)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email">
            <input type="email" className="input" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <Field label="Location">
            <input className="input" value={form.location} placeholder="e.g. Kochi" onChange={(e) => set({ location: e.target.value })} />
          </Field>
          <Field label="Source">
            <select className="input" value={form.source} onChange={(e) => set({ source: e.target.value as Lead['source'] })}>
              {SOURCES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
          {SOURCE_DETAIL[form.source] && (
            <Field label={SOURCE_DETAIL[form.source]!.label}>
              <input className="input" value={form.sourceDetail} placeholder={SOURCE_DETAIL[form.source]!.placeholder} onChange={(e) => set({ sourceDetail: e.target.value })} />
            </Field>
          )}
          <Field label="Status">
            <select className="input" value={form.status} onChange={(e) => set({ status: e.target.value as LeadStatus })}>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="Attendee">
            <SearchSelect
              value={form.ownerId}
              onChange={(ownerId) => set({ ownerId })}
              options={employeeOptions(db.employees.filter((e) => e.role !== 'foreman' && e.role !== 'super_admin'))}
              searchPlaceholder="Search people"
              title="Attendee"
            />
          </Field>
        </div>
        <Field label="Site location link" hint={linkHint(form.siteLink, form.coords)}>
          <input
            className="input" value={form.siteLink} inputMode="url"
            placeholder="Paste the Google Maps link the client sent"
            onChange={(e) => {
              const siteLink = e.target.value
              const parsed = parseMapLink(siteLink)
              set({ siteLink, ...(parsed && 'coords' in parsed ? { coords: parsed.coords } : {}) })
            }}
          />
        </Field>
        <PinField value={form.coords} onChange={(coords) => set({ coords })} query={form.location} />
        <Field label="Requirement">
          <textarea rows={2} className="input" value={form.requirement} placeholder="e.g. Terrace garden, approx 1200 sq ft" onChange={(e) => set({ requirement: e.target.value })} />
        </Field>
        <Field label="Notes">
          <textarea rows={2} className="input" value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  )
}
