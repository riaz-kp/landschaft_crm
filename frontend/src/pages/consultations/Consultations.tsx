import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { usePermissions } from '../../state/permissions'
import { can } from '../../domain/roles'
import { remindLabel, visitPeople, visitSubject } from '../../domain/siteVisits'
import { clientSite, consultationPlace, visitPlace } from '../../domain/places'
import { addDays, formatDate, formatDateLong, formatTime, timeRange, today } from '../../domain/format'
import {
  DAY_END, DAY_START, DURATIONS, SLOT_MINUTES, WORK_END, WORK_START, offHours, consultants, endOf, findClash, firstFreeSlot, hostsOf, layoutLanes, onDiaries, onDiary,
  partyName, slotTimes, toMinutes,
} from '../../domain/consultations'
import type { Consultation, LatLng, SiteVisit } from '../../domain/types'
import {
  PageHeader, Section, EmptyState, Badge, StatusBadge, StatTile, Modal, Field, FormError, Checkbox,
} from '../../components/ui'
import { Icon } from '../../components/Icon'
import { SearchSelect } from '../../components/SearchSelect'
import { PinField } from '../../components/PinField'
import { directionsUrl } from '../../components/mapLinks'
import { clientOptions, leadOptions } from '../../components/pickerOptions'
import { DiaryMap, type DiaryItem } from './DiaryMap'
import { DIARY_COLOUR } from '../../components/mapPins'

const MODES: Consultation['mode'][] = ['Office', 'Site', 'Phone', 'Video']
/** One pixel per minute keeps the arithmetic obvious: a 60-minute meeting is 60px tall. */
const PX_PER_MIN = 1

function mondayOf(iso: string): string {
  const day = new Date(iso + 'T00:00:00').getDay()
  return addDays(iso, -((day + 6) % 7))
}

const isSunday = (iso: string) => new Date(iso + 'T00:00:00').getDay() === 0

/** The diary shows Monday to Saturday, so on a Sunday "this week" means the coming one. */
function currentWeekStart(): string {
  return isSunday(today()) ? addDays(today(), 1) : mondayOf(today())
}

type Draft = { date: string; start: string; hostId?: string }

/** A site visit takes up an hour on the diary; the visit itself has no set length. */
const VISIT_MINS = 60

/** A visit with a time sits on the grid; the rest go in the "any time" row. */
const onGrid = (v: SiteVisit) => Boolean(v.time) && toMinutes(v.time!) >= DAY_START && toMinutes(v.time!) < DAY_END

/**
 * The consultation diaries — the CEO's, the Design Director's and the Head of
 * Execution's — with the team's site visits alongside. Every role can see
 * them and book a slot; the person whose diary it is, or the CEO's office,
 * marks consultations done or cancels them. Tick boxes choose what shows, and the map shows where
 * everything is.
 */
export function Consultations() {
  const db = useDb()
  const { user, roleKey } = useSession()
  const { canView } = usePermissions()
  const [weekStart, setWeekStart] = useState(currentWeekStart)
  // The diary opens at 8 AM; the night hours are a scroll away. Once per grid, so it stays where it was scrolled.
  const gridRef = (node: HTMLDivElement | null) => {
    if (!node || node.dataset.opened) return
    node.scrollTop = (WORK_START - 60 - DAY_START) * PX_PER_MIN
    node.dataset.opened = '1'
  }
  const [booking, setBooking] = useState<Draft | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [visitId, setVisitId] = useState<string | null>(null)
  const [view, setView] = useState<'calendar' | 'map'>('calendar')
  const canSeeVisits = canView('Site Visits')
  const [show, setShow] = useState({ consultations: true, visits: true })
  const showVisits = show.visits && canSeeVisits

  const hosts = consultants(db.employees)
  // Someone who keeps a diary opens on their own; everyone else sees all of them.
  const [hostId, setHostId] = useState<string>(() => (hosts.some((h) => h.id === user.id) ? user.id : 'all'))
  const diary = hostId === 'all' ? db.consultations : onDiary(db.consultations, hostId, db.employees)
  const hostName = (c: Consultation) => hostsOf(c, db.employees).map((id) => db.employees.find((e) => e.id === id)?.name).filter(Boolean).join(', ') || '—'
  // Monday to Saturday — Sunday is the weekly off.
  const days = Array.from({ length: 6 }, (_, i) => addDays(weekStart, i))
  // A phone shows one day of the week at a time rather than a grid to scroll sideways.
  const [phoneDay, setPhoneDay] = useState(today)
  const focusDay = days.includes(phoneDay) ? phoneDay : days[0]
  const scheduled = diary.filter((c) => c.status === 'Scheduled')
  const upcoming = scheduled
    .filter((c) => c.date >= today())
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
  const past = diary
    .filter((c) => c.status !== 'Scheduled')
    .sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start))
  const todays = upcoming.filter((c) => c.date === today())
  const thisWeek = scheduled.filter((c) => c.date >= days[0] && c.date <= addDays(weekStart, 6))
  const bookedMinutes = thisWeek.reduce((s, c) => s + c.durationMins, 0)
  // Measured against working hours, though anything can be booked outside them.
  const capacity = 6 * (WORK_END - WORK_START)

  const name = (c: Consultation) => partyName(c, db.clients, db.leads, db.employees)
  const staffName = (id: string) => db.employees.find((e) => e.id === id)?.name ?? '—'
  const opened = db.consultations.find((c) => c.id === openId)
  const openedVisit = db.siteVisits.find((v) => v.id === visitId)
  const siteVisits = db.siteVisits
    .filter((v) => v.status === 'Scheduled' && v.date >= today())
    .sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')))
  const weekVisits = showVisits ? db.siteVisits.filter((v) => v.status !== 'Cancelled' && v.date >= days[0] && v.date <= days[5]) : []
  const shownConsultations = show.consultations ? scheduled : []
  const anyTime = days.some((d) => weekVisits.some((v) => v.date === d && !onGrid(v)))
  const hasItems = (date: string) => shownConsultations.some((c) => c.date === date) || weekVisits.some((v) => v.date === date)

  // Everything the map can show, before its own date range is applied.
  const mapItems: DiaryItem[] = [
    ...(show.consultations ? diary.filter((c) => c.status !== 'Cancelled') : []).map((c): DiaryItem => {
      const place = consultationPlace(c, db.projects)
      return {
        id: c.id, kind: 'consultation', date: c.date, time: c.start, title: c.purpose, done: c.status === 'Completed',
        sub: `${name(c)} · ${c.mode}`, place,
        missing: place ? undefined : c.mode === 'Site' ? 'site not pinned — open it to pin the place' : `${c.mode.toLowerCase()} meeting, no site to map`,
      }
    }),
    ...(showVisits ? db.siteVisits.filter((v) => v.status !== 'Cancelled') : []).map((v): DiaryItem => {
      const place = visitPlace(v, db.projects)
      const people = visitPeople(v)
      return {
        id: v.id, kind: 'visit', date: v.date, time: v.time, title: `Site visit — ${visitSubject(v, db.leads, db.clients)}`,
        done: v.status === 'Completed', sub: `${staffName(v.assignedTo)}${people.length > 1 ? ` + ${people.length - 1}` : ''} · ${v.location}`,
        place, missing: place ? undefined : 'not pinned — edit the visit to pin it',
      }
    }),
  ]

  return (
    <div>
      <PageHeader
        title="Consultations"
        subtitle={`Consultation diaries for ${hosts.map((h) => h.name).join(', ') || 'the team'}. Everyone can see them and book a slot.`}
        actions={<button onClick={() => {
          const base = today() < days[0] ? days[0] : today()
          const date = isSunday(base) ? addDays(base, 1) : base
          const host = hostId === 'all' ? hosts.find((h) => h.role === 'ceo')?.id : hostId
          setBooking({ date, start: firstFreeSlot(onDiary(db.consultations, host, db.employees), date, 60) ?? '10:00', hostId: host })
        }} className="btn-primary">
          <Icon name="plus" className="h-4 w-4" /> Book consultation
        </button>}
      />

      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Today" value={todays.length} sub={todays[0] ? `Next at ${formatTime(todays[0].start)}` : 'Nothing booked'} />
        <StatTile label="This Week" value={thisWeek.length} />
        <StatTile label="Week Booked" value={`${Math.round((bookedMinutes / capacity) * 100)}%`} sub={`${Math.round(bookedMinutes / 60)}h of consultation hours`} />
        <StatTile label="Upcoming" value={upcoming.length} tone="blue" sub={`${upcoming.filter((c) => c.postponements?.length).length} postponed`} />
      </div>

      {hosts.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Whose diary">
          {[{ id: 'all', name: 'All diaries' }, ...hosts].map((h) => (
            <button
              key={h.id} type="button" onClick={() => setHostId(h.id)} aria-pressed={hostId === h.id}
              className={`chip py-1.5 text-sm ${hostId === h.id ? 'chip-on' : ''}`}
            >
              {h.name}
            </button>
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-stone-200/60 p-1" role="group" aria-label="View">
          {([['calendar', 'Calendar', 'calendar'], ['map', 'Map', 'map']] as const).map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              aria-pressed={view === key}
              className={`flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-sm font-semibold transition ${view === key ? 'bg-white text-brand-800 shadow-sm' : 'text-stone-500 hover:text-stone-800'}`}
            >
              <Icon name={icon} className="h-4 w-4" /> {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-stone-200 bg-white px-4 py-2 shadow-sm">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">Show</span>
          <Checkbox
            checked={show.consultations}
            onChange={(consultations) => setShow({ ...show, consultations })}
            label={<span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: DIARY_COLOUR.consultation }} /> Consultations</span>}
          />
          {canSeeVisits && (
            <Checkbox
              checked={show.visits}
              onChange={(visits) => setShow({ ...show, visits })}
              label={<span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: DIARY_COLOUR.visit }} /> Site visits</span>}
            />
          )}
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-4">
        {view === 'map' ? (
          <Section
            className="xl:col-span-3"
            title="Where everything is"
            description="Site consultations and site visits on the map. Office, phone and video meetings have no site, so they are listed without a pin."
          >
            <DiaryMap
              items={mapItems}
              week={[days[0], days[5]]}
              onOpen={(i) => (i.kind === 'visit' ? setVisitId(i.id) : setOpenId(i.id))}
            />
          </Section>
        ) : (
        <Section
          className="xl:col-span-3"
          title={`${formatDateLong(days[0])} – ${formatDateLong(days[5])}`}
          description="Click a free slot to book it."
          actions={
            <div className="flex items-center gap-2">
              <button onClick={() => setWeekStart(addDays(weekStart, -7))} className="btn-secondary px-3" aria-label="Previous week">‹</button>
              <button onClick={() => setWeekStart(currentWeekStart())} className="btn-secondary">This week</button>
              <button onClick={() => setWeekStart(addDays(weekStart, 7))} className="btn-secondary px-3" aria-label="Next week">›</button>
            </div>
          }
        >
          <div className="grid grid-cols-6 gap-1 border-b border-stone-100 p-2 md:hidden">
            {days.map((date) => (
              <button
                key={date}
                type="button"
                onClick={() => setPhoneDay(date)}
                className={`flex flex-col items-center rounded-lg py-1.5 text-[11px] font-semibold leading-tight ${
                  date === focusDay ? 'bg-brand-600 text-white' : date === today() ? 'bg-brand-50 text-brand-800' : 'text-stone-500'
                }`}
              >
                <span>{new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })}</span>
                <span className="tabular-nums">{formatDate(date).slice(0, 2)}</span>
                {hasItems(date) && <span className={`mt-0.5 h-1 w-1 rounded-full ${date === focusDay ? 'bg-white' : 'bg-brand-500'}`} />}
              </button>
            ))}
          </div>
          {/* The whole day scrolls; it opens at the start of the working day. */}
          <div ref={gridRef} className="scroll-x max-h-[70vh] overflow-y-auto">
            <div className="flex md:min-w-[720px]">
              {/* Hour labels */}
              <div className="w-14 shrink-0 border-r border-stone-100">
                <div className="sticky top-0 z-20 h-10 bg-white" />
                {anyTime && <div className="sticky top-10 z-20 flex h-8 items-center justify-end border-b border-stone-100 bg-white pr-2 text-[10px] font-semibold uppercase text-stone-400">Any time</div>}
                {Array.from({ length: (DAY_END - DAY_START) / 60 }, (_, i) => DAY_START + i * 60).map((m) => (
                  <div key={m} style={{ height: 60 * PX_PER_MIN }} className={`pr-2 text-right text-[11px] tabular-nums ${offHours(m) ? 'text-stone-300' : 'text-stone-400'}`}>
                    {formatTime(`${String(m / 60).padStart(2, '0')}:00`).replace(':00 ', ' ')}
                  </div>
                ))}
              </div>
              {days.map((date) => {
                const events = shownConsultations.filter((c) => c.date === date)
                const visits = weekVisits.filter((v) => v.date === date)
                const timed = visits.filter(onGrid)
                const loose = visits.filter((v) => !onGrid(v))
                const lanes = layoutLanes([
                  ...events.map((c) => ({ key: c.id, start: toMinutes(c.start), end: toMinutes(c.start) + c.durationMins })),
                  ...timed.map((v) => ({ key: v.id, start: toMinutes(v.time!), end: Math.min(DAY_END, toMinutes(v.time!) + VISIT_MINS) })),
                ])
                const across = (key: string) => {
                  const { lane, lanes: of } = lanes.get(key) ?? { lane: 0, lanes: 1 }
                  return { left: `calc(${(lane * 100) / of}% + 3px)`, width: `calc(${100 / of}% - 6px)` }
                }
                const isToday = date === today()
                return (
                  <div key={date} className={`${date === focusDay ? '' : 'hidden md:block'} min-w-0 flex-1 border-r border-stone-100 last:border-r-0`}>
                    <div className={`sticky top-0 z-10 flex h-10 flex-col items-center justify-center border-b border-stone-200 text-xs ${isToday ? 'bg-brand-50 font-bold text-brand-800' : 'bg-white font-semibold text-stone-500'}`}>
                      <span>{new Date(date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })}</span>
                      <span className="tabular-nums">{formatDate(date).slice(0, 5)}</span>
                    </div>
                    {anyTime && (
                      <div className="sticky top-10 z-10 flex h-8 items-center gap-1 overflow-hidden border-b border-stone-100 bg-white px-1">
                        {loose.slice(0, 1).map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setVisitId(v.id)}
                            title={`Site visit — ${visitSubject(v, db.leads, db.clients)}`}
                            className="flex min-w-0 flex-1 items-center gap-1 rounded-md bg-sky-50 px-1.5 py-1 text-left text-[10px] font-medium text-sky-900 ring-1 ring-inset ring-sky-200 hover:brightness-95"
                          >
                            <Icon name="pin" className="h-3 w-3 shrink-0" />
                            <span className="truncate">{visitSubject(v, db.leads, db.clients)}</span>
                          </button>
                        ))}
                        {loose.length > 1 && <span className="shrink-0 text-[10px] font-semibold text-sky-700">+{loose.length - 1}</span>}
                      </div>
                    )}
                    <div className="relative" style={{ height: (DAY_END - DAY_START) * PX_PER_MIN }}>
                      {slotTimes().map((start) => {
                        const pastSlot = date < today()
                        const after = offHours(toMinutes(start))
                        return (
                          <button
                            key={start}
                            type="button"
                            disabled={pastSlot}
                            onClick={() => setBooking({ date, start, hostId: hostId === 'all' ? undefined : hostId })}
                            style={{ height: SLOT_MINUTES * PX_PER_MIN }}
                            className={`block w-full border-b border-dashed border-stone-100 ${pastSlot ? 'cursor-default bg-stone-50/60' : after ? 'bg-stone-50/70 hover:bg-brand-50' : 'hover:bg-brand-50'}`}
                            aria-label={`Book ${formatDate(date)} at ${start}`}
                          />
                        )
                      })}
                      {events.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setOpenId(c.id)}
                          style={{
                            top: (toMinutes(c.start) - DAY_START) * PX_PER_MIN,
                            height: Math.max(24, c.durationMins * PX_PER_MIN - 2),
                            ...across(c.id),
                          }}
                          className={`absolute overflow-hidden rounded-md border-l-4 px-1.5 py-1 text-left text-[11px] leading-tight shadow-sm ${
                            c.bookedBy === user.id ? 'border-clay-500 bg-clay-50 text-clay-900' : 'border-brand-600 bg-brand-50 text-brand-900'
                          } hover:brightness-95`}
                        >
                          <span className="block font-semibold tabular-nums">{timeRange(c.start, endOf(c))}</span>
                          <span className="block truncate">{c.purpose}</span>
                          <span className="block truncate opacity-70">{c.postponements?.length ? "↻ " : ""}{name(c)}</span>
                        </button>
                      ))}
                      {timed.map((v) => {
                        const start = toMinutes(v.time!)
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setVisitId(v.id)}
                            style={{
                              top: (start - DAY_START) * PX_PER_MIN,
                              height: Math.max(24, (Math.min(DAY_END, start + VISIT_MINS) - start) * PX_PER_MIN - 2),
                              ...across(v.id),
                            }}
                            className={`absolute overflow-hidden rounded-md border-l-4 border-sky-500 bg-sky-50 px-1.5 py-1 text-left text-[11px] leading-tight text-sky-900 shadow-sm hover:brightness-95 ${
                              v.status === 'Completed' ? 'opacity-60' : ''
                            }`}
                          >
                            <span className="flex items-center gap-1 font-semibold tabular-nums">
                              <Icon name="pin" className="h-3 w-3 shrink-0" />{v.status === 'Completed' && '✓ '}{formatTime(v.time!)}
                            </span>
                            <span className="block truncate">Site visit — {visitSubject(v, db.leads, db.clients)}</span>
                            <span className="block truncate opacity-70">{v.location}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          <p className="border-t border-stone-100 px-5 py-2.5 text-xs text-stone-400">
            <span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-clay-400 align-middle" /> booked by you
            <span className="ml-4 mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-brand-500 align-middle" /> booked by others
            {showVisits && <><span className="ml-4 mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-sky-500 align-middle" /> site visit</>}
          </p>
        </Section>
        )}

        <div className="space-y-6">
          {show.consultations && (
          <Section title="Upcoming">
            {upcoming.length === 0 ? (
              <EmptyState title="Nothing booked." />
            ) : (
              <ul className="divide-y divide-stone-100">
                {upcoming.slice(0, 8).map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setOpenId(c.id)} className="block w-full px-5 py-3 text-left hover:bg-stone-50">
                      <p className="text-xs font-semibold tabular-nums text-brand-700">
                        {c.date === today() ? 'Today' : formatDateLong(c.date)} · {formatTime(c.start)}
                      </p>
                      <p className="mt-0.5 text-sm font-medium text-stone-800">{c.purpose}</p>
                      <p className="text-xs text-stone-400">
                        {hostId === 'all' && <>With {hostName(c)} · </>}{name(c)} · {c.mode} · booked by {staffName(c.bookedBy)}
                      </p>
                      {c.postponements?.length ? <span className="mt-1 inline-block"><Badge tone="violet">Postponed from {formatDate(c.postponements[0].fromDate)}</Badge></span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          )}

          {showVisits && (
            <Section
              title="Site Visits"
              description={siteVisits.length ? `${siteVisits.length} coming up` : undefined}
              actions={<Link to="/consultations/site-visits" className="text-sm font-semibold text-brand-700">All visits</Link>}
            >
              {siteVisits.length === 0 ? (
                <EmptyState title="No site visits coming up." icon="pin" />
              ) : (
                <ul className="divide-y divide-stone-100">
                  {siteVisits.slice(0, 5).map((v) => {
                    const people = visitPeople(v)
                    return (
                      <li key={v.id}>
                        <button onClick={() => setVisitId(v.id)} className="block w-full px-5 py-3 text-left hover:bg-stone-50">
                          <p className="text-xs font-semibold tabular-nums text-sky-700">
                            {v.date === today() ? 'Today' : formatDateLong(v.date)}{v.time && ` · ${formatTime(v.time)}`}
                          </p>
                          <p className="mt-0.5 text-sm font-medium text-stone-800">{visitSubject(v, db.leads, db.clients)}</p>
                          <p className="text-xs text-stone-400">
                            {v.location} · {staffName(v.assignedTo)}{people.length > 1 && ` + ${people.length - 1}`}
                            {people.includes(user.id) && <span className="ml-1.5 font-semibold text-sky-700">· you're on it</span>}
                          </p>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </Section>
          )}

          {show.consultations && (
          <Section title="Recent">
            {past.length === 0 ? (
              <EmptyState title="No past consultations." />
            ) : (
              <ul className="divide-y divide-stone-100">
                {past.slice(0, 5).map((c) => (
                  <li key={c.id}>
                    <button onClick={() => setOpenId(c.id)} className="flex w-full items-start justify-between gap-2 px-5 py-3 text-left hover:bg-stone-50">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-stone-800">{c.purpose}</span>
                        <span className="block text-xs text-stone-400">{formatDate(c.date)} · {name(c)}</span>
                      </span>
                      <StatusBadge status={c.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          )}
        </div>
      </div>

      {booking && <BookingModal draft={booking} onClose={() => setBooking(null)} />}
      {opened && (
        <DetailsModal
          consultation={opened}
          canManage={can.manageConsultations(roleKey) || hostsOf(opened, db.employees).includes(user.id)}
          isBooker={opened.bookedBy === user.id}
          onClose={() => setOpenId(null)}
        />
      )}
      {openedVisit && <VisitDetailsModal visit={openedVisit} onClose={() => setVisitId(null)} />}
    </div>
  )
}

/** A site visit opened from the diary or the map — who, when, where, and the way there. */
function VisitDetailsModal({ visit: v, onClose }: { visit: SiteVisit; onClose: () => void }) {
  const db = useDb()
  const place = visitPlace(v, db.projects)
  const people = visitPeople(v).map((id) => db.employees.find((e) => e.id === id)?.name).filter(Boolean)

  return (
    <Modal
      title={`Site visit — ${visitSubject(v, db.leads, db.clients)}`}
      onClose={onClose}
      footer={<>
        <Link to="/consultations/site-visits" className="btn-secondary mr-auto">Open in Site Visits</Link>
        {place && (
          <a href={directionsUrl(place.coords)} target="_blank" rel="noreferrer" className="btn-primary">
            <Icon name="map" className="h-4 w-4" /> Directions
          </a>
        )}
      </>}
    >
      <dl className="grid gap-4 sm:grid-cols-2">
        {[
          ['When', `${formatDateLong(v.date)}${v.time ? ` · ${formatTime(v.time)}` : ''}`],
          ['Where', `${v.location}${place?.fromProject ? ` (pinned at ${place.label})` : ''}`],
          ['Led by', people[0] ?? '—'],
          ['Going along', people.slice(1).join(', ') || 'No one else'],
          ['Reminder', remindLabel(v.remindDaysBefore)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="label">{label}</dt>
            <dd className="mt-1 text-sm text-stone-800">{value}</dd>
          </div>
        ))}
        <div>
          <dt className="label">Status</dt>
          <dd className="mt-1"><StatusBadge status={v.status} /></dd>
        </div>
      </dl>
      {v.notes && (
        <div className="mt-4">
          <p className="label">Notes</p>
          <p className="mt-1 text-sm text-stone-700">{v.notes}</p>
        </div>
      )}
    </Modal>
  )
}

function BookingModal({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const db = useDb()
  const { user } = useSession()
  const hosts = consultants(db.employees)
  const [form, setForm] = useState({
    hostIds: [draft.hostId ?? hosts[0]?.id].filter(Boolean) as string[],
    date: draft.date,
    start: draft.start,
    durationMins: 60,
    party: 'Client' as 'Client' | 'Lead' | 'Other',
    // Nobody picked to begin with, so the client or lead is always a choice, not a pre-filled first entry.
    clientId: '',
    leadId: '',
    attendee: '',
    attendeeIds: [] as string[],
    purpose: '',
    mode: 'Office' as Consultation['mode'],
    location: '',
    coords: undefined as LatLng | undefined,
    notes: '',
  })
  const [error, setError] = useState<string | null>(null)
  const set = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setError(null) }
  // A site meeting with a client defaults to their project site; with a lead, to where the lead is.
  const projectSite = form.party === 'Client' ? clientSite(form.clientId, db.projects) : undefined
  const suggestedPlace = projectSite?.label ?? (form.party === 'Lead' ? db.leads.find((l) => l.id === form.leadId)?.location : undefined) ?? ''

  const clash = findClash(onDiaries(db.consultations, form.hostIds, db.employees), form.date, form.start, form.durationMins)
  const clashWith = clash && hostsOf(clash, db.employees).filter((id) => form.hostIds.includes(id))
    .map((id) => db.employees.find((e) => e.id === id)?.name).filter(Boolean).join(' & ')
  // Anyone in the office can be ticked into an internal meeting, apart from the consultants already taking it.
  const teamMembers = db.employees
    .filter((e) => e.role !== 'super_admin' && !form.hostIds.includes(e.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
  const overruns = toMinutes(form.start) + form.durationMins > DAY_END

  const save = () => {
    if (!form.purpose.trim()) return setError('Say what the consultation is about.')
    if (form.date < today()) return setError('Pick today or a later date.')
    if (isSunday(form.date)) return setError('Sunday is the weekly off — pick another day.')
    if (overruns) return setError('That runs past midnight. Pick an earlier time or a shorter slot.')
    if (hosts.length && !form.hostIds.length) return setError('Tick who the consultation is with.')
    if (clash) return setError(`Clashes with "${clash.purpose}" on ${clashWith || 'the diary'} (${timeRange(clash.start, endOf(clash))}).`)
    if (form.party === 'Client' && !form.clientId) return setError('Pick the client.')
    if (form.party === 'Lead' && !form.leadId) return setError('Pick the lead.')
    if (form.party === 'Other' && !form.attendeeIds.length && !form.attendee.trim()) return setError('Tick who from the team is in it, or name who it is with.')
    const attendeeIds = teamMembers.filter((e) => form.attendeeIds.includes(e.id)).map((e) => e.id)
    api.consultations.create({
      hostId: form.hostIds[0],
      hostIds: form.hostIds.length ? form.hostIds : undefined,
      attendeeIds: form.party === 'Other' && attendeeIds.length ? attendeeIds : undefined,
      date: form.date,
      start: form.start,
      durationMins: form.durationMins,
      purpose: form.purpose.trim(),
      clientId: form.party === 'Client' ? form.clientId : undefined,
      leadId: form.party === 'Lead' ? form.leadId : undefined,
      attendee: form.party === 'Other' ? form.attendee.trim() || undefined : undefined,
      mode: form.mode,
      location: form.mode === 'Site' ? (form.location.trim() || suggestedPlace || undefined) : undefined,
      coords: form.mode === 'Site' ? form.coords : undefined,
      bookedBy: user.id,
      notes: form.notes.trim() || undefined,
    })
    onClose()
  }

  return (
    <Modal
      title="Book a consultation"
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Cancel</button>
        <button onClick={save} className="btn-primary">Book slot</button>
      </>}
    >
      <div className="space-y-4">
        {hosts.length > 1 && (
          <div>
            <p className="label">Consultation with <span className="font-normal normal-case tracking-normal text-stone-400">· tick one or more</span></p>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Consultation with">
              {hosts.map((h) => {
                const on = form.hostIds.includes(h.id)
                return (
                  <button
                    key={h.id} type="button" role="checkbox" aria-checked={on}
                    onClick={() => set({ hostIds: toggle(form.hostIds, h.id), attendeeIds: form.attendeeIds.filter((id) => id !== h.id) })}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${on ? 'bg-brand-600 text-white' : 'border border-stone-300 bg-white text-stone-600 hover:bg-stone-50'}`}
                  >
                    <span className={`flex h-4 w-4 items-center justify-center rounded border ${on ? 'border-white bg-white text-brand-700' : 'border-stone-400'}`}>
                      {on && <Icon name="check" className="h-3 w-3" />}
                    </span>
                    {h.name}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Date" required>
            <input type="date" min={today()} className="input" value={form.date} onChange={(e) => set({ date: e.target.value })} />
          </Field>
          <Field label="Start" required>
            <select className="input" value={form.start} onChange={(e) => set({ start: e.target.value })}>
              {slotTimes().map((t) => <option key={t} value={t}>{formatTime(t)}</option>)}
            </select>
          </Field>
          <Field label="Length">
            <select className="input" value={form.durationMins} onChange={(e) => set({ durationMins: Number(e.target.value) })}>
              {DURATIONS.map((d) => <option key={d} value={d}>{d} min</option>)}
            </select>
          </Field>
        </div>
        {(clash || overruns) && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            {clash
              ? <>Taken{clashWith && <> for {clashWith}</>}: <strong>{clash.purpose}</strong> runs {timeRange(clash.start, endOf(clash))}.</>
              : 'This slot runs past midnight.'}
          </p>
        )}

        <div>
          <p className="label">With</p>
          <div className="mt-2 flex gap-2">
            {(['Client', 'Lead', 'Other'] as const).map((p) => (
              <button
                key={p} type="button" onClick={() => set({ party: p })}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${form.party === p ? 'bg-brand-600 text-white' : 'border border-stone-300 bg-white text-stone-600 hover:bg-stone-50'}`}
              >
                {p === 'Other' ? 'Internal / other' : p}
              </button>
            ))}
          </div>
          <div className="mt-2">
            {form.party === 'Client' && (
              <SearchSelect
                value={form.clientId}
                onChange={(clientId) => set({ clientId })}
                options={clientOptions(db.clients)}
                searchPlaceholder="Search clients by name, phone or place"
                ariaLabel="Client"
                title="Client"
              />
            )}
            {form.party === 'Lead' && (
              <SearchSelect
                value={form.leadId}
                onChange={(leadId) => set({ leadId })}
                options={leadOptions(db.leads.filter((l) => l.status !== 'Lost'))}
                searchPlaceholder="Search leads"
                ariaLabel="Lead"
                title="Lead"
              />
            )}
            {form.party === 'Other' && (
              <div className="space-y-2">
                <div className="max-h-52 overflow-y-auto rounded-xl border border-stone-200 p-1.5">
                  <div className="grid gap-0.5 sm:grid-cols-2">
                    {teamMembers.map((e) => {
                      const on = form.attendeeIds.includes(e.id)
                      return (
                        <label key={e.id} className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${on ? 'bg-brand-50 text-brand-900' : 'text-stone-700 hover:bg-stone-50'}`}>
                          <input
                            type="checkbox" className="h-4 w-4 rounded accent-brand-600" checked={on}
                            onChange={() => set({ attendeeIds: toggle(form.attendeeIds, e.id) })}
                          />
                          <span className="truncate">{e.name}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
                <input className="input" placeholder="Anyone from outside the team (optional)" value={form.attendee} onChange={(e) => set({ attendee: e.target.value })} aria-label="Others attending" />
              </div>
            )}
          </div>
        </div>

        <Field label="Purpose" required>
          <input className="input" value={form.purpose} onChange={(e) => set({ purpose: e.target.value })} placeholder="What the consultation is about" />
        </Field>
        <Field label="Where">
          <select className="input" value={form.mode} onChange={(e) => set({ mode: e.target.value as Consultation['mode'] })}>
            {MODES.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
        {form.mode === 'Site' && (
          <div className="space-y-2 rounded-2xl border border-stone-200 bg-stone-50/60 p-4">
            <Field label="Site address">
              <input className="input" value={form.location} placeholder={suggestedPlace || 'e.g. Kowdiar, Thiruvananthapuram'} onChange={(e) => set({ location: e.target.value })} />
            </Field>
            <PinField
              value={form.coords}
              onChange={(coords) => set({ coords })}
              query={form.location || suggestedPlace}
              fallback={projectSite ? `Not pinned — shown at the client's project site, ${projectSite.label}` : undefined}
            />
          </div>
        )}
        <Field label="Notes">
          <textarea rows={2} className="input" value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      </div>
    </Modal>
  )
}

function DetailsModal({
  consultation: c, canManage, isBooker, onClose,
}: { consultation: Consultation; canManage: boolean; isBooker: boolean; onClose: () => void }) {
  const db = useDb()
  const { user } = useSession()
  const [notes, setNotes] = useState(c.notes ?? '')
  const [postponing, setPostponing] = useState(false)
  const scheduled = c.status === 'Scheduled'
  const canChange = scheduled && (canManage || isBooker)

  const finish = (status: Consultation['status']) => {
    api.consultations.setStatus(c.id, status, notes.trim() || undefined)
    onClose()
  }

  if (postponing) {
    return <PostponeModal consultation={c} byId={user.id} onClose={() => setPostponing(false)} onDone={onClose} />
  }

  const staffName = (id: string) => db.employees.find((e) => e.id === id)?.name ?? '—'
  const place = consultationPlace(c, db.projects)

  return (
    <Modal
      title={c.purpose}
      onClose={onClose}
      footer={canChange ? <>
        <button onClick={() => finish('Cancelled')} className="btn-danger mr-auto">
          {canManage ? 'Cancel consultation' : 'Cancel my booking'}
        </button>
        <button onClick={() => setPostponing(true)} className="btn-secondary">
          <Icon name="postpone" className="h-4 w-4" /> Postpone
        </button>
        {canManage && <button onClick={() => finish('Completed')} className="btn-primary">Mark completed</button>}
      </> : undefined}
    >
      <dl className="grid gap-4 sm:grid-cols-2">
        {[
          ['When', `${formatDateLong(c.date)} · ${timeRange(c.start, endOf(c))}`],
          [hostsOf(c, db.employees).length > 1 ? 'Diaries' : 'Diary', hostsOf(c, db.employees).map(staffName).join(', ') || '—'],
          ['With', partyName(c, db.clients, db.leads, db.employees)],
          ['Where', c.mode === 'Site' && (c.location || place) ? `Site · ${c.location || place!.label}` : c.mode],
          ['Booked by', staffName(c.bookedBy)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="label">{label}</dt>
            <dd className="mt-1 text-sm text-stone-800">{value}</dd>
          </div>
        ))}
        <div>
          <dt className="label">Status</dt>
          <dd className="mt-1 flex gap-1.5">
            <StatusBadge status={c.status} />
            {c.postponements?.length ? <Badge tone="violet">Postponed ×{c.postponements.length}</Badge> : null}
          </dd>
        </div>
      </dl>

      {c.postponements?.length ? (
        <div className="mt-4 rounded-xl bg-violet-50/60 p-3">
          <p className="label mb-2 text-violet-700">Postponement history</p>
          <ol className="space-y-2">
            {c.postponements.map((p, i) => (
              <li key={i} className="text-sm text-stone-700">
                <span className="tabular-nums text-stone-500 line-through">{formatDate(p.fromDate)} {formatTime(p.fromStart)}</span>
                {' → '}
                <span className="font-medium tabular-nums">{formatDate(p.toDate)} {formatTime(p.toStart)}</span>
                <span className="block text-xs text-stone-500">
                  {p.reason} — {staffName(p.by)}, {formatDate(p.at.slice(0, 10))}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {c.mode === 'Site' && (
        <div className="mt-4 space-y-2">
          {canChange && (
            <PinField
              value={c.coords}
              onChange={(coords) => api.consultations.setPlace(c.id, c.location, coords)}
              query={c.location || place?.label}
              fallback={place?.fromProject ? `Not pinned — shown at the client's project site, ${place.label}` : undefined}
            />
          )}
          {place && (
            <a href={directionsUrl(place.coords)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700">
              <Icon name="map" className="h-4 w-4" /> Directions to the site
            </a>
          )}
        </div>
      )}

      <div className="mt-4">
        {scheduled && canManage ? (
          <Field label="Notes">
            <textarea rows={3} className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Outcome, decisions, follow-ups…" />
          </Field>
        ) : c.notes ? (
          <>
            <p className="label">Notes</p>
            <p className="mt-1 text-sm text-stone-700">{c.notes}</p>
          </>
        ) : null}
      </div>
      {scheduled && !canManage && !isBooker && (
        <p className="mt-4"><Badge tone="stone">Only the person whose diary it is, the CEO's office or the person who booked can change this.</Badge></p>
      )}
    </Modal>
  )
}

/** Moves a consultation to another free slot, keeping a note of why. */
function PostponeModal({
  consultation: c, byId, onClose, onDone,
}: { consultation: Consultation; byId: string; onClose: () => void; onDone: () => void }) {
  const db = useDb()
  const firstDay = (() => {
    let d = c.date < today() ? today() : addDays(c.date, 1)
    if (isSunday(d)) d = addDays(d, 1)
    return d
  })()
  const [date, setDate] = useState(firstDay)
  const sameDiary = onDiaries(db.consultations, hostsOf(c, db.employees), db.employees)
  const [start, setStart] = useState(() => firstFreeSlot(sameDiary.filter((x) => x.id !== c.id), firstDay, c.durationMins) ?? c.start)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const clash = findClash(sameDiary, date, start, c.durationMins, c.id)
  const overruns = toMinutes(start) + c.durationMins > DAY_END
  const free = slotTimes().filter((t) => toMinutes(t) + c.durationMins <= DAY_END && !findClash(sameDiary, date, t, c.durationMins, c.id))

  const save = () => {
    if (date < today()) return setError('Pick today or a later date.')
    if (isSunday(date)) return setError('Sunday is the weekly off — pick another day.')
    if (date === c.date && start === c.start) return setError('Pick a different date or time.')
    if (overruns) return setError('That runs past midnight. Pick an earlier time.')
    if (clash) return setError(`Clashes with "${clash.purpose}" (${timeRange(clash.start, endOf(clash))}).`)
    if (!reason.trim()) return setError('Say why it is being postponed — the other side will ask.')
    api.consultations.postpone(c.id, date, start, reason.trim(), byId)
    onDone()
  }

  return (
    <Modal
      title="Postpone consultation"
      onClose={onClose}
      footer={<>
        <button onClick={onClose} className="btn-secondary">Back</button>
        <button onClick={save} className="btn-primary"><Icon name="postpone" className="h-4 w-4" /> Postpone</button>
      </>}
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-stone-50 p-3 text-sm">
          <p className="font-medium text-stone-900">{c.purpose}</p>
          <p className="mt-0.5 text-stone-500">
            Currently {formatDateLong(c.date)} · {formatTime(c.start)}–{formatTime(endOf(c))} · {c.durationMins} min
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="New date" required>
            <input
              type="date" min={today()} className="input" value={date}
              onChange={(e) => {
                const d = e.target.value
                setDate(d)
                setError(null)
                const slot = firstFreeSlot(sameDiary.filter((x) => x.id !== c.id), d, c.durationMins)
                if (slot) setStart(slot)
              }}
            />
          </Field>
          <Field label="New start" required>
            <select className="input" value={start} onChange={(e) => { setStart(e.target.value); setError(null) }}>
              {slotTimes().map((t) => (
                <option key={t} value={t} disabled={!free.includes(t)}>
                  {formatTime(t)}{free.includes(t) ? '' : ' — taken'}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {isSunday(date) && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">Sunday is the weekly off.</p>}
        {!isSunday(date) && free.length === 0 && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">That day is fully booked — try another day.</p>
        )}
        <Field label="Reason" required>
          <textarea rows={2} className="input" value={reason} placeholder="e.g. Client travelling — asked to move to next week" onChange={(e) => { setReason(e.target.value); setError(null) }} />
        </Field>
        <FormError message={error} />
      </div>
    </Modal>
  )
}
