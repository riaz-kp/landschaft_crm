import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { addDays, formatDateLong, today } from '../../domain/format'
import { PHOTO_SESSIONS } from '../../domain/types'
import { unreadRemarks } from '../../domain/chat'
import { SiteName, StatusBadge } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { FieldCard } from '../../shells/FieldShell'
import { SiteMap } from './SiteMap'
import { SelfAttendanceCard } from '../../components/SelfAttendance'
import { SiteTag } from '../../components/SiteTag'
import { foremanSites, type ForemanSite, type SiteState } from '../../domain/sites'

/** "Thu 31" */
const dayLabel = (iso: string) =>
  `${new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' })} ${Number(iso.slice(8))}`

/**
 * Step one of the foreman flow: MY SITES → SELECT SITE → DAILY WORK REPORT.
 * Each site also opens its map, with directions, so the foreman can find it.
 */
export function MySites() {
  const db = useDb()
  const { user } = useSession()
  const navigate = useNavigate()
  const [mapFor, setMapFor] = useState<string | null>(null)
  const [tab, setTab] = useState<SiteState>('Live')

  const mine = foremanSites(db.siteAssignments, db.projects, user.id)
  // Where they are planned today comes first.
  const isToday = (s: ForemanSite) => s.state === 'Live' && s.days.includes(today())
  const live = mine.filter((s) => s.state === 'Live').sort((a, b) => Number(isToday(b)) - Number(isToday(a)))
  const finished = mine.filter((s) => s.state === 'Finished')
  // The choice only shows once there is a finished site, so it is ignored without one.
  const showing: SiteState = finished.length ? tab : 'Live'
  const sites = showing === 'Live' ? live : finished

  return (
    <div>
      <h1 className="text-xl font-bold text-stone-900">My Sites</h1>
      <p className="mt-1 text-sm text-stone-500">
        Select a site to file today's work report — {formatDateLong(today())}
      </p>

      <SelfAttendanceCard className="mt-4" />

      {finished.length > 0 && (
        <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-stone-200/60 p-1" role="group" aria-label="Which sites">
          {([['Live', live.length], ['Finished', finished.length]] as const).map(([key, count]) => (
            <button
              key={key} type="button" onClick={() => setTab(key)} aria-pressed={showing === key}
              className={`rounded-lg py-2 text-sm font-semibold transition ${showing === key ? 'bg-white text-brand-800 shadow-sm' : 'text-stone-500'}`}
            >
              {key} <span className="tabular-nums opacity-60">{count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="mt-5 space-y-3">
        {sites.map((entry) => {
          const site = entry.project
          // Nothing more to report on a finished site: its remarks and map stay open.
          const reporting = entry.state === 'Live'
          const plannedToday = isToday(entry)
          const ahead = reporting ? entry.days.filter((d) => d > today() && d <= addDays(today(), 7)) : []
          const report = db.reports.find(
            (r) => r.projectId === site.id && r.foremanId === user.id && r.date === today(),
          )
          const unread = unreadRemarks(db.projectMessages, db.chatReads, user.id, site.id)
          return (
            <div key={site.id} className={`overflow-hidden rounded-2xl border bg-white shadow-card ${plannedToday ? 'border-amber-400 ring-1 ring-amber-400' : 'border-stone-200'}`}>
              <button onClick={() => navigate(`/field/report/${site.id}`)} disabled={!reporting} className="block w-full p-4 text-left">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-base font-semibold text-stone-900">
                      <SiteName name={site.siteLocation} />
                    </p>
                    <p className="mt-0.5 truncate text-sm text-stone-500">{site.name}</p>
                    <p className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium text-stone-400">
                      {plannedToday && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-xs font-bold text-amber-950">
                          <Icon name="pin" className="h-3 w-3" /> Today
                        </span>
                      )}
                      <SiteTag site={entry} /> {site.code}
                    </p>
                    {ahead.length > 0 && (
                      <p className="mt-2 text-xs text-stone-500">Next here: {ahead.map(dayLabel).join(', ')}</p>
                    )}
                  </div>
                  {reporting && <div className="flex shrink-0 flex-col items-end gap-2">
                    {report ? (
                      <StatusBadge status={report.status} />
                    ) : (
                      <span className="text-xs font-medium text-stone-400">Not started</span>
                    )}
                    <Icon name="chevron" className="h-5 w-5 text-stone-300" />
                  </div>}
                </div>
                {reporting && <div className="mt-3 flex gap-2">
                  {PHOTO_SESSIONS.map((session) => {
                    const done = report?.photos.some((p) => p.session === session)
                    return (
                      <span
                        key={session}
                        className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                          done ? 'bg-brand-50 text-brand-700' : 'bg-stone-100 text-stone-500'
                        }`}
                      >
                        <Icon name={done ? 'check' : session === 'Morning' ? 'sun' : 'moon'} className="h-3.5 w-3.5" />
                        {session} photo{done ? '' : ' due'}
                      </span>
                    )
                  })}
                </div>}
                {report?.status === 'Sent Back' && report.reviewNote && (
                  <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
                    <span className="font-semibold">Sent back:</span> {report.reviewNote}
                  </p>
                )}
              </button>
              <div className={`grid border-t border-stone-100 text-sm font-semibold ${reporting ? 'grid-cols-3' : 'grid-cols-2'}`}>
                {reporting && <button onClick={() => navigate(`/field/report/${site.id}`)} className="flex items-center justify-center gap-1.5 py-2.5 text-brand-700 hover:bg-stone-50">
                  <Icon name="doc" className="h-4 w-4" /> Report
                </button>}
                <button onClick={() => navigate(`/field/chat/${site.id}`)} className="flex items-center justify-center gap-1.5 border-l border-stone-100 py-2.5 text-stone-700 hover:bg-stone-50">
                  <Icon name="chat" className="h-4 w-4" /> Remarks
                  {unread > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{unread}</span>}
                </button>
                <button
                  onClick={() => setMapFor(mapFor === site.id ? null : site.id)}
                  aria-expanded={mapFor === site.id}
                  className={`flex items-center justify-center gap-1.5 border-l border-stone-100 py-2.5 hover:bg-stone-50 ${mapFor === site.id ? 'bg-brand-50 text-brand-800' : 'text-stone-700'}`}
                >
                  <Icon name="map" className="h-4 w-4" /> Map
                </button>
              </div>
              {mapFor === site.id && (
                <div className="border-t border-stone-100 bg-stone-50/50 p-4">
                  <SiteMap project={site} />
                </div>
              )}
            </div>
          )
        })}

        {sites.length === 0 && (
          <FieldCard>
            <p className="py-6 text-center text-sm text-stone-400">
              {finished.length ? 'No live sites at the moment.' : 'No sites assigned to you at the moment.'}
            </p>
          </FieldCard>
        )}
      </div>
    </div>
  )
}
