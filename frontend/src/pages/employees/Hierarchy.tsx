import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { usePermissions } from '../../state/permissions'
import { useSession } from '../../state/session'
import { ROLES, hasPermission, titleOf } from '../../domain/roles'
import { DEPARTMENTS, MODULES, type Department, type Employee, type ID, type RoleKey } from '../../domain/types'
import {
  NODE_H, NODE_W, ROOT_ID, chainOf, layoutOrg, managerIds, teamOf, type OrgNode,
} from '../../domain/hierarchy'
import { Avatar, Modal, PageHeader, Pills, SearchInput, Section } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { BrandMark } from '../../components/Logo'

/** One colour per department: the card's edge and the line that leads to it. */
const DEPT_COLOR: Record<Department, string> = {
  Management: '#7c3aed', Design: '#2563eb', Execution: '#2d6b46', AMC: '#a36243', Accounts: '#d97706', Marketing: '#78716c',
}

const ZOOMS = [0.4, 0.5, 0.6, 0.75, 0.9, 1, 1.15, 1.3]
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const COLLAPSED_KEY = 'hierarchy.collapsed'

/**
 * Employees → Hierarchy. The reporting lines as a mind map, coloured by
 * department, with each login role, who holds it and what it opens below.
 * Anyone who may edit employees can drag a card onto someone else to change
 * who that person reports to.
 */
export function Hierarchy() {
  const db = useDb()
  const navigate = useNavigate()
  const { can, canView } = usePermissions()
  const { user } = useSession()
  const canMove = can('Employees', 'edit')
  // Profiles open with the Employees permission; anyone may open their own.
  const canOpen = (id: ID) => canView('Employees') || id === user.id
  const people = db.employees.filter((e) => e.role !== 'super_admin')

  const [collapsed, setCollapsed] = useState<Set<ID>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as ID[]) } catch { return new Set() }
  })
  useEffect(() => { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed])) }, [collapsed])

  const [department, setDepartment] = useState<Department | 'All'>('All')
  const [role, setRole] = useState<RoleKey | 'all'>('all')
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const filtering = department !== 'All' || role !== 'all' || Boolean(q)
  const matches = (e: Employee) =>
    (department === 'All' || e.department === department)
    && (role === 'all' || e.role === role)
    && (!q || [e.name, titleOf(e), ROLES[e.role].title, e.department].some((v) => v.toLowerCase().includes(q)))
  const matched = filtering ? people.filter(matches) : []
  const matchedIds = new Set(matched.map((e) => e.id))

  // A match hidden in a folded branch opens the branch, without forgetting the fold.
  const shownCollapsed = useMemo(() => {
    if (!filtering) return collapsed
    const open = new Set(matched.flatMap((e) => chainOf(db.employees, e.id)))
    return new Set([...collapsed].filter((id) => !open.has(id)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed, filtering, matched.map((e) => e.id).join(), db.employees])
  const layout = useMemo(() => layoutOrg(db.employees, shownCollapsed), [db.employees, shownCollapsed])

  const toggle = (id: ID) => setCollapsed((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  // ---------------------------------------------------------------- zoom and pan

  const viewport = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const fitted = useRef(false)
  const fit = (widthOnly = false) => {
    const el = viewport.current
    if (!el) return
    const byWidth = (el.clientWidth - 8) / layout.width
    const byHeight = (el.clientHeight - 8) / layout.height
    setScale(clamp(widthOnly ? byWidth : Math.min(byWidth, byHeight), widthOnly ? 0.6 : 0.3, 1))
  }
  // On opening, the chart fills the width (zoomed out a little on a small screen).
  useEffect(() => {
    if (fitted.current || !layout.nodes.length) return
    fitted.current = true
    fit(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.nodes.length])
  const zoom = (dir: 1 | -1) => setScale((s) => {
    const at = ZOOMS.findIndex((z) => z >= s - 0.001)
    const i = at < 0 ? ZOOMS.length - 1 : at
    return ZOOMS[clamp(dir > 0 ? (ZOOMS[i] > s + 0.001 ? i : i + 1) : i - 1, 0, ZOOMS.length - 1)]
  })

  // Ctrl / ⌘ + wheel (and a trackpad pinch) zooms the chart rather than the page.
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setScale((s) => clamp(s * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 0.3, 1.3))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // With a mouse, dragging the empty background pans; a finger already scrolls.
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    if ((e.target as HTMLElement).closest('[data-node],button,a')) return
    const el = viewport.current!
    pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
    el.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = pan.current
    if (!start) return
    viewport.current!.scrollLeft = start.left - (e.clientX - start.x)
    viewport.current!.scrollTop = start.top - (e.clientY - start.y)
  }
  const endPan = () => { pan.current = null }

  // A search or role filter brings its first match into view.
  useEffect(() => {
    if (!filtering || !matched.length) return
    const node = layout.nodes.find((n) => matchedIds.has(n.id))
    const el = viewport.current
    if (!node || !el) return
    el.scrollTo({
      left: Math.max(0, (node.x + NODE_W / 2) * scale - el.clientWidth / 2),
      top: Math.max(0, (node.y + NODE_H / 2) * scale - el.clientHeight / 2),
      behavior: 'smooth',
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, role, department])

  // ---------------------------------------------------------------- moving someone

  const [dragId, setDragId] = useState<ID | null>(null)
  const [overId, setOverId] = useState<ID | null>(null)
  const [moving, setMoving] = useState<{ person: Employee; to?: Employee } | null>(null)
  const blocked = useMemo(
    () => (dragId ? new Set([dragId, ...teamOf(db.employees, dragId)]) : new Set<ID>()),
    [dragId, db.employees],
  )
  const dragged = dragId ? db.employees.find((e) => e.id === dragId) : undefined
  const canDropOn = (n: OrgNode) =>
    Boolean(dragged) && !blocked.has(n.id) && (n.id === ROOT_ID ? Boolean(dragged!.reportsTo) : dragged!.reportsTo !== n.id)

  // ---------------------------------------------------------------- picture

  const [saving, setSaving] = useState(false)
  const downloadImage = async () => {
    if (!canvas.current) return
    setSaving(true)
    try {
      const { domToPng } = await import('modern-screenshot')
      const url = await domToPng(canvas.current, {
        scale: 2, backgroundColor: '#ffffff', width: layout.width, height: layout.height, style: { transform: 'none' },
      })
      const a = document.createElement('a')
      a.href = url
      a.download = 'Landschaft hierarchy.png'
      a.click()
    } catch {
      window.alert('The picture could not be made. Try again, or take a screenshot instead.')
    } finally {
      setSaving(false)
    }
  }

  // ---------------------------------------------------------------- page

  const levels = people.reduce((m, e) => Math.max(m, chainOf(db.employees, e.id).length + 1), 0)
  const managers = managerIds(db.employees).filter((id) => people.some((p) => p.id === id))
  const mapRef = useRef<HTMLDivElement>(null)

  return (
    <div>
      <PageHeader
        title="Hierarchy"
        subtitle={<>
          Who reports to whom, by department, and what each role is for.
          {canView('Employees') && <> Open anyone for their profile{canMove && <> — or drag a card onto someone else to change who they report to</>}.</>}
        </>}
        actions={
          <button onClick={() => void downloadImage()} className="btn-secondary" disabled={saving || !people.length}>
            <Icon name="image" className="h-4 w-4" /> {saving ? 'Making picture…' : 'Download picture'}
          </button>
        }
      />

      <div ref={mapRef} className="scroll-mt-24">
        <Section
          title="Mind map"
          description={`${people.length} people · ${levels} ${levels === 1 ? 'level' : 'levels'} · ${managers.length} with a team`}
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <button onClick={() => setCollapsed(new Set())} className="btn-ghost px-2.5 py-1.5 text-[13px]" disabled={!collapsed.size}>
                Expand all
              </button>
              <button onClick={() => setCollapsed(new Set(managers.filter((id) => id !== layout.root.id)))} className="btn-ghost px-2.5 py-1.5 text-[13px]">
                Collapse all
              </button>
              <span className="mx-1 hidden h-5 w-px bg-stone-200 sm:block" />
              <div className="flex items-center rounded-xl border border-stone-200 bg-white">
                <button onClick={() => zoom(-1)} className="btn-icon" aria-label="Zoom out" disabled={scale <= ZOOMS[0]}>
                  <span className="text-lg leading-none">−</span>
                </button>
                <button onClick={() => setScale(1)} className="w-12 text-center text-xs font-semibold tabular-nums text-stone-600" title="Actual size">
                  {Math.round(scale * 100)}%
                </button>
                <button onClick={() => zoom(1)} className="btn-icon" aria-label="Zoom in" disabled={scale >= ZOOMS[ZOOMS.length - 1]}>
                  <Icon name="plus" className="h-4 w-4" />
                </button>
              </div>
              <button onClick={() => fit()} className="btn-ghost px-2.5 py-1.5 text-[13px]">Fit</button>
            </div>
          }
        >
          <div className="flex flex-col gap-3 border-b border-stone-100 px-5 py-3 2xl:flex-row 2xl:items-center 2xl:justify-between">
            <Pills<Department | 'All'>
              active={department}
              onChange={setDepartment}
              options={[
                { key: 'All', label: 'All', count: people.length },
                ...DEPARTMENTS
                  .map((d) => ({ key: d, label: d, count: people.filter((e) => e.department === d).length }))
                  .filter((o) => o.count > 0),
              ]}
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as RoleKey | 'all')}
                className="input sm:w-56"
                aria-label="Role"
              >
                <option value="all">All roles</option>
                {(Object.keys(ROLES) as RoleKey[]).filter((r) => r !== 'super_admin').map((r) => (
                  <option key={r} value={r}>{ROLES[r].title} ({people.filter((e) => e.role === r).length})</option>
                ))}
              </select>
              <SearchInput value={query} onChange={setQuery} placeholder="Find a person or title…" className="min-w-0 sm:w-60" />
            </div>
          </div>

          {filtering && (
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 bg-brand-50/50 px-5 py-2 text-sm text-stone-600">
              <span>
                {matched.length ? <><strong className="text-stone-900">{matched.length}</strong> {matched.length === 1 ? 'person matches' : 'people match'} — highlighted below.</> : 'No one matches.'}
              </span>
              <button onClick={() => { setDepartment('All'); setRole('all'); setQuery('') }} className="text-sm font-semibold text-brand-700">
                Clear
              </button>
            </div>
          )}

          <div
            ref={viewport}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            className="relative h-[65vh] min-h-[380px] cursor-grab overflow-auto bg-canvas active:cursor-grabbing"
            style={{ backgroundImage: 'radial-gradient(#d6d3d1 1px, transparent 1px)', backgroundSize: '20px 20px' }}
          >
            {people.length === 0 ? (
              <p className="p-10 text-center text-sm text-stone-500">No employees yet.</p>
            ) : (
              <div style={{ width: layout.width * scale, height: layout.height * scale }} className="relative">
                <div
                  ref={canvas}
                  className="absolute left-0 top-0 origin-top-left"
                  style={{ width: layout.width, height: layout.height, transform: `scale(${scale})` }}
                >
                  <svg width={layout.width} height={layout.height} className="pointer-events-none absolute inset-0" aria-hidden="true">
                    {layout.nodes.filter((n) => !n.collapsed).flatMap((n) => n.children.map((c) => {
                      const x1 = n.x + NODE_W
                      const y1 = n.y + NODE_H / 2
                      const x2 = c.x
                      const y2 = c.y + NODE_H / 2
                      const mx = (x1 + x2) / 2
                      const lit = !filtering || matchedIds.has(c.id)
                      return (
                        <path
                          key={`${n.id}-${c.id}`}
                          d={`M${x1} ${y1} C${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke={c.employee ? DEPT_COLOR[c.employee.department] : '#a8a29e'}
                          strokeWidth={2}
                          strokeLinecap="round"
                          opacity={lit ? 0.6 : 0.15}
                        />
                      )
                    }))}
                  </svg>

                  {layout.nodes.map((n) => (
                    <NodeCard
                      key={n.id}
                      node={n}
                      dim={filtering && !matchedIds.has(n.id)}
                      lit={filtering && matchedIds.has(n.id)}
                      draggable={canMove && n.id !== ROOT_ID}
                      dropping={overId === n.id}
                      faded={Boolean(dragId) && blocked.has(n.id)}
                      openable={Boolean(n.employee) && canOpen(n.id)}
                      onOpen={() => n.employee && canOpen(n.id) && navigate(`/employees/${n.id}`)}
                      onToggle={() => toggle(n.id)}
                      onDragStart={() => setDragId(n.id)}
                      onDragEnd={() => { setDragId(null); setOverId(null) }}
                      onDragOver={(e) => {
                        if (!canDropOn(n)) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = 'move'
                        if (overId !== n.id) setOverId(n.id)
                      }}
                      onDragLeave={() => overId === n.id && setOverId(null)}
                      onDrop={(e) => {
                        e.preventDefault()
                        if (dragged && canDropOn(n)) setMoving({ person: dragged, to: n.employee })
                        setDragId(null)
                        setOverId(null)
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 border-t border-stone-100 px-5 py-3 text-xs text-stone-500 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {DEPARTMENTS.filter((d) => people.some((e) => e.department === d)).map((d) => (
                <span key={d} className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: DEPT_COLOR[d] }} />
                  {d}
                </span>
              ))}
            </div>
            <span className="hidden sm:inline">Drag the background to move around · Ctrl / ⌘ + scroll to zoom</span>
          </div>

          {layout.unassigned.length > 0 && (
            <div className="flex gap-2.5 border-t border-amber-100 bg-amber-50/70 px-5 py-3 text-sm text-amber-900">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p>
                No manager set for{' '}
                {layout.unassigned.map((e, i) => (
                  <span key={e.id}>
                    {i > 0 && (i === layout.unassigned.length - 1 ? ' and ' : ', ')}
                    {canOpen(e.id)
                      ? <Link to={`/employees/${e.id}`} className="font-semibold underline-offset-2 hover:underline">{e.name}</Link>
                      : <strong>{e.name}</strong>}
                  </span>
                ))}
                {canMove ? ' — drag them onto their manager, or set Reports To on their profile.' : '.'}
              </p>
            </div>
          )}
        </Section>
      </div>

      <RolesSection
        people={db.employees}
        activeRole={role}
        canOpen={canOpen}
        onShow={(r) => {
          setRole((cur) => (cur === r ? 'all' : r))
          setDepartment('All')
          setQuery('')
          mapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }}
      />

      {moving && (
        <Modal
          title="Change reporting line"
          onClose={() => setMoving(null)}
          footer={<>
            <button onClick={() => setMoving(null)} className="btn-secondary">Cancel</button>
            <button
              onClick={() => {
                api.employees.update(moving.person.id, { reportsTo: moving.to?.id })
                setMoving(null)
              }}
              className="btn-primary"
            >
              Confirm
            </button>
          </>}
        >
          <div className="flex items-center gap-3">
            <Avatar name={moving.person.name} src={moving.person.photo} />
            <div className="text-sm text-stone-600">
              <strong className="text-stone-900">{moving.person.name}</strong> will report to{' '}
              <strong className="text-stone-900">{moving.to?.name ?? 'no one'}</strong>
              {moving.person.reportsTo && (
                <> instead of {db.employees.find((e) => e.id === moving.person.reportsTo)?.name ?? 'their current manager'}</>
              )}
              .
              {(() => {
                const team = teamOf(db.employees, moving.person.id).size
                return team > 0 ? <> The {team} {team === 1 ? 'person' : 'people'} under them move with them.</> : null
              })()}
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- a card on the map

function NodeCard({
  node, dim, lit, draggable, dropping, faded, openable, onOpen, onToggle, onDragStart, onDragEnd, onDragOver, onDragLeave, onDrop,
}: {
  node: OrgNode; dim: boolean; lit: boolean; draggable: boolean; dropping: boolean; faded: boolean
  openable: boolean; onOpen: () => void; onToggle: () => void
  onDragStart: () => void; onDragEnd: () => void
  onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void
}) {
  const e = node.employee
  const color = e ? DEPT_COLOR[e.department] : '#25553a'
  const roleTitle = e && ROLES[e.role].title
  const title = e && titleOf(e)
  const state = dropping
    ? 'ring-2 ring-amber-500 bg-amber-50'
    : lit ? 'ring-2 ring-brand-500 shadow-lift' : ''

  return (
    <div
      data-node
      className={`absolute transition-opacity ${dim || faded ? 'opacity-30' : ''}`}
      style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div
        role={openable ? 'link' : undefined}
        tabIndex={openable ? 0 : undefined}
        draggable={draggable}
        onDragStart={(ev) => {
          ev.dataTransfer.setData('text/plain', node.id)
          ev.dataTransfer.effectAllowed = 'move'
          onDragStart()
        }}
        onDragEnd={onDragEnd}
        onClick={onOpen}
        onKeyDown={(ev) => ev.key === 'Enter' && onOpen()}
        title={e ? `${e.name} — ${title}${roleTitle !== title ? ` (${roleTitle})` : ''}` : undefined}
        className={`flex h-full items-center gap-3 overflow-hidden rounded-2xl border border-stone-200 bg-white py-2 pl-3 pr-4 shadow-card transition hover:border-stone-300 hover:shadow-lift ${
          openable ? 'cursor-pointer' : ''
        } ${draggable ? 'active:cursor-grabbing' : ''} ${state}`}
        style={{ borderLeft: `4px solid ${color}` }}
      >
        {e ? (
          <>
            <Avatar name={e.name} src={e.photo} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-stone-900">{e.name}</p>
              <p className="truncate text-xs text-stone-600">{title}</p>
              <p className="mt-0.5 truncate text-[10px] font-semibold uppercase tracking-wider" style={{ color }}>
                {roleTitle !== title ? roleTitle : e.department}
              </p>
            </div>
          </>
        ) : (
          <>
            <BrandMark size={36} />
            <div className="min-w-0">
              <p className="font-display text-sm font-bold tracking-wide text-stone-900">LANDSCHAFT</p>
              <p className="text-xs text-stone-500">{node.teamSize} people</p>
            </div>
          </>
        )}
      </div>

      {node.children.length > 0 && node.id !== ROOT_ID && (
        <button
          onClick={onToggle}
          className={`absolute -right-3 top-1/2 flex h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded-full border px-1.5 text-[11px] font-bold tabular-nums shadow-sm transition ${
            node.collapsed ? 'border-transparent text-white' : 'border-stone-300 bg-white text-stone-500 hover:text-stone-800'
          }`}
          style={node.collapsed ? { background: color } : undefined}
          aria-label={node.collapsed ? `Show ${node.teamSize} under ${e?.name}` : `Hide the team under ${e?.name}`}
          title={node.collapsed ? `Show ${node.teamSize} more` : 'Hide team'}
        >
          {node.collapsed ? `+${node.teamSize}` : '−'}
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- roles

function RolesSection({
  people, activeRole, onShow, canOpen,
}: { people: Employee[]; activeRole: RoleKey | 'all'; onShow: (role: RoleKey) => void; canOpen: (id: ID) => boolean }) {
  const { settings } = useDb()
  const { can } = usePermissions()

  return (
    <Section
      title="Roles"
      description="Each login role, who holds it and what it opens. A person's title can differ from their role — the role decides their access."
      className="mt-6"
      actions={can('Settings', 'view') && (
        <Link to="/settings" className="text-sm font-semibold text-brand-700">Change permissions</Link>
      )}
    >
      <div className="grid gap-4 p-5 md:grid-cols-2 xl:grid-cols-3">
        {(Object.keys(ROLES) as RoleKey[]).map((key) => {
          const role = ROLES[key]
          const holders = people.filter((e) => e.role === key)
          const opens = MODULES.filter((m) => hasPermission(settings.permissions, key, m, 'view'))
          const manages = (m: (typeof MODULES)[number]) =>
            hasPermission(settings.permissions, key, m, 'create') || hasPermission(settings.permissions, key, m, 'edit')
          const active = activeRole === key
          return (
            <div
              key={key}
              className={`flex flex-col rounded-2xl border bg-white p-4 transition ${
                active ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-stone-200'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-stone-900">{role.title}</h3>
                  <p className="mt-1 text-sm text-stone-500">{role.remit}</p>
                </div>
                <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold tabular-nums text-stone-600">
                  {holders.length}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {holders.length === 0 && <span className="text-sm text-stone-400">No one holds this role.</span>}
                {holders.map((e) => {
                  const chip = 'inline-flex items-center gap-1.5 rounded-full border border-stone-200 py-0.5 pl-0.5 pr-2.5 text-xs font-medium text-stone-700'
                  const inner = <><Avatar name={e.name} src={e.photo} size="sm" />{e.name}</>
                  return canOpen(e.id) ? (
                    <Link key={e.id} to={`/employees/${e.id}`} className={`${chip} hover:border-brand-300 hover:bg-brand-50`} title={titleOf(e)}>
                      {inner}
                    </Link>
                  ) : <span key={e.id} className={chip} title={titleOf(e)}>{inner}</span>
                })}
              </div>

              <div className="mt-4 border-t border-stone-100 pt-3">
                <p className="label mb-2">Opens</p>
                {key === 'super_admin' ? (
                  <p className="text-sm text-stone-600">Everything, always — the access cannot be changed.</p>
                ) : key === 'foreman' ? (
                  <p className="text-sm text-stone-600">The field app only: their sites, crew attendance and daily work reports.</p>
                ) : opens.length === 0 ? (
                  <p className="text-sm text-stone-400">Nothing yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {opens.map((m) => (
                      <span
                        key={m}
                        className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                          manages(m) ? 'bg-brand-50 text-brand-800 ring-1 ring-inset ring-brand-600/20' : 'bg-stone-100 text-stone-600'
                        }`}
                        title={manages(m) ? 'Can add and edit' : 'View only'}
                      >
                        {m}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {key !== 'super_admin' && holders.length > 0 && (
                <button
                  onClick={() => onShow(key)}
                  className={`mt-4 self-start text-sm font-semibold ${active ? 'text-stone-500' : 'text-brand-700'}`}
                >
                  {active ? 'Clear from map' : 'Show on map'}
                </button>
              )}
            </div>
          )
        })}
      </div>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-stone-100 px-5 py-3 text-xs text-stone-500">
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-md bg-brand-50 px-1.5 py-0.5 font-medium text-brand-800 ring-1 ring-inset ring-brand-600/20">Module</span>
          can add and edit
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-md bg-stone-100 px-1.5 py-0.5 font-medium text-stone-600">Module</span>
          view only
        </span>
      </p>
    </Section>
  )
}
