import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { formatDateLong, formatTime, today } from '../../domain/format'
import type { MapPlace } from '../../domain/places'
import { Pills, EmptyState } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { directionsUrl, kmBetween, nearestFirst, routeUrl } from '../../components/mapLinks'
import { formatDrive, formatKm, roadRoute, type RoadRoute } from '../../components/roadRoute'
import type { LatLng } from '../../domain/types'
import { DIARY_COLOUR, escapeHtml, pinIcon } from '../../components/mapPins'

/** A consultation or site visit as the diary map shows it. */
export interface DiaryItem {
  id: string
  kind: 'consultation' | 'visit'
  date: string
  time?: string
  title: string
  sub: string
  done: boolean
  place?: MapPlace
  /** Why it has no pin, when it has none. */
  missing?: string
}

type Range = 'upcoming' | 'week' | 'all'

/** Google Maps takes nine stops between the start and the last one. */
const MAX_STOPS = 10

/**
 * Where the consultations and site visits are, on one map. Pins are green for
 * consultations and blue for site visits; pick one to see it beside the map,
 * get directions or open it. Anything that cannot be placed is listed with
 * the reason. "My location" shows where the phone is; a route through several
 * stops opens in Google Maps in the order set here.
 */
export function DiaryMap({
  items, week, onOpen, filtered = false,
}: {
  items: DiaryItem[]; week: [string, string]; onOpen: (item: DiaryItem) => void
  /** The items are already filtered by the page: show them all, without the map's own date choice. */
  filtered?: boolean
}) {
  const [range, setRange] = useState<Range>(filtered ? 'all' : 'upcoming')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const routeLayer = useRef<L.LayerGroup | null>(null)
  // Where the phone is, once asked for.
  const [me, setMe] = useState<LatLng | null>(null)
  const [locating, setLocating] = useState(false)
  const [geoError, setGeoError] = useState<string | null>(null)
  // The route: stops in the order they are visited, and whether it starts from here.
  const [planning, setPlanning] = useState(false)
  const [route, setRoute] = useState<string[]>([])
  const [fromMe, setFromMe] = useState(true)

  const inRange = (i: DiaryItem) =>
    range === 'all' || (range === 'week' ? i.date >= week[0] && i.date <= week[1] : i.date >= today() && !i.done)
  const shown = items
    .filter(inRange)
    .sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')))
  const pinned = shown.filter((i) => i.place)
  const unpinned = shown.filter((i) => !i.place)
  const selected = pinned.find((i) => i.id === selectedId)
  const byId = new Map(items.filter((i) => i.place).map((i) => [i.id, i]))
  const stops = route.map((id) => byId.get(id)).filter((i): i is DiaryItem => Boolean(i))
  const at = (i: DiaryItem) => i.place!.coords
  const inRoute = (id: string) => route.includes(id)
  const toggleStop = (id: string) => setRoute((r) => (r.includes(id) ? r.filter((x) => x !== id) : r.length >= MAX_STOPS ? r : [...r, id]))
  const move = (id: string, by: -1 | 1) => setRoute((r) => {
    const i = r.indexOf(id)
    const j = i + by
    if (i < 0 || j < 0 || j >= r.length) return r
    const next = [...r]
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  })
  const origin = fromMe ? me ?? undefined : undefined
  const legs = [...(origin ? [origin] : []), ...stops.map(at)]
  const routeKm = legs.slice(1).reduce((sum, p, i) => sum + kmBetween(legs[i], p), 0)

  const locate = () => {
    if (!navigator.geolocation) return setGeoError('This device cannot share its location.')
    setLocating(true)
    setGeoError(null)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude }
        setMe(here)
        setLocating(false)
        map.current?.setView([here.lat, here.lng], Math.max(map.current.getZoom(), 12))
      },
      (err) => {
        setLocating(false)
        setGeoError(err.code === err.PERMISSION_DENIED ? 'Location is blocked for this site — allow it in the browser to use My location.' : 'Could not find your location. Try again outside or with GPS on.')
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    )
  }

  useEffect(() => {
    if (!el.current || map.current) return
    const m = L.map(el.current, { zoomControl: true }).setView([10.2, 76.4], 7)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m)
    map.current = m
    layer.current = L.layerGroup().addTo(m)
    routeLayer.current = L.layerGroup().addTo(m)
    const resize = setTimeout(() => m.invalidateSize(), 150)
    return () => { clearTimeout(resize); m.remove(); map.current = null; layer.current = null; routeLayer.current = null }
  }, [])

  useEffect(() => {
    const group = layer.current
    if (!group) return
    group.clearLayers()
    for (const i of pinned) {
      const marker = L.marker([i.place!.coords.lat, i.place!.coords.lng], {
        icon: pinIcon(DIARY_COLOUR[i.kind], i.id === selectedId),
        zIndexOffset: i.id === selectedId ? 1000 : 0,
        title: i.title,
        opacity: i.done ? 0.6 : 1,
      })
      marker.bindTooltip(
        `<strong>${escapeHtml(i.title)}</strong><br/>${escapeHtml(formatDateLong(i.date))}${i.time ? ` · ${formatTime(i.time)}` : ''}<br/>${escapeHtml(i.place!.label)}`,
        { direction: 'top', offset: [0, -30] },
      )
      marker.on('click', () => setSelectedId(i.id))
      group.addLayer(marker)
    }
  }, [pinned, selectedId])

  // My location, the route's line and its numbered stops.
  const routeKey = `${me?.lat},${me?.lng}|${fromMe}|${stops.map((s) => s.id).join(',')}`
  const legsKey = legs.map((p) => `${p.lat},${p.lng}`).join(';')

  // The route along the roads, asked for once the stops settle. Until it comes,
  // or if the routing service cannot be reached, the stops are joined straight.
  const [road, setRoad] = useState<{ key: string; route?: RoadRoute; failed?: boolean } | null>(null)
  useEffect(() => {
    if (legs.length < 2) return
    const ctrl = new AbortController()
    const wait = setTimeout(() => {
      void roadRoute(legs, ctrl.signal).then((route) => {
        if (!ctrl.signal.aborted) setRoad({ key: legsKey, route, failed: !route })
      })
    }, 400)
    return () => { clearTimeout(wait); ctrl.abort() }
  }, [legsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const current = road?.key === legsKey ? road : null
  const routing = legs.length >= 2 && !current
  const onRoad = current?.route
  /** The drive into stop n: from the stop before it, or from my location into the first. */
  const legInto = (n: number) => onRoad?.legs[origin ? n : n - 1]

  useEffect(() => {
    const group = routeLayer.current
    if (!group) return
    group.clearLayers()
    if (me) {
      group.addLayer(L.circleMarker([me.lat, me.lng], { radius: 14, color: '#2563eb', weight: 0, fillOpacity: 0.15 }))
      group.addLayer(L.circleMarker([me.lat, me.lng], { radius: 7, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).bindTooltip('You are here', { direction: 'top' }))
    }
    if (stops.length) {
      if (onRoad) {
        group.addLayer(L.polyline(onRoad.line, { color: '#fff', weight: 8, opacity: 0.9 }))
        group.addLayer(L.polyline(onRoad.line, { color: '#2563eb', weight: 5, opacity: 0.85 }))
      } else if (legs.length >= 2) {
        group.addLayer(L.polyline(legs.map((p) => [p.lat, p.lng] as [number, number]), { color: '#1c1917', weight: 3, opacity: 0.5, dashArray: '6 8' }))
      }
      stops.forEach((s, n) => {
        group.addLayer(L.marker([at(s).lat, at(s).lng], {
          interactive: false,
          zIndexOffset: 2000,
          icon: L.divIcon({
            className: '',
            html: `<span style="display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:9999px;background:#1c1917;color:#fff;font:700 11px/1 system-ui;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35)">${n + 1}</span>`,
            iconSize: [20, 20],
            iconAnchor: [-6, 44],
          }),
        }))
      })
    }
  }, [routeKey, onRoad]) // eslint-disable-line react-hooks/exhaustive-deps

  // Frame the pins whenever the set changes, not on every selection.
  const frameKey = pinned.map((i) => i.id).join(',')
  useEffect(() => {
    const m = map.current
    if (!m || pinned.length === 0) return
    if (pinned.length === 1) m.setView([pinned[0].place!.coords.lat, pinned[0].place!.coords.lng], 12)
    else m.fitBounds(L.latLngBounds(pinned.map((i) => [i.place!.coords.lat, i.place!.coords.lng])), { padding: [40, 40], maxZoom: 13 })
  }, [frameKey])

  const pick = (i: DiaryItem) => {
    setSelectedId(i.id)
    if (i.place) map.current?.setView([i.place.coords.lat, i.place.coords.lng], Math.max(map.current.getZoom(), 12))
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 px-5 py-3">
        {filtered ? <span /> : (
          <Pills<Range>
            active={range}
            onChange={setRange}
            options={[
              { key: 'upcoming', label: 'Upcoming' },
              { key: 'week', label: 'This week' },
              { key: 'all', label: 'All' },
            ]}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-stone-500">{pinned.length} on the map{unpinned.length ? ` · ${unpinned.length} without a place` : ''}</span>
          <button type="button" onClick={locate} disabled={locating} className="btn-secondary py-1.5 text-xs">
            <Icon name="pin" className="h-3.5 w-3.5" /> {locating ? 'Finding you…' : 'My location'}
          </button>
          <button
            type="button" onClick={() => setPlanning((p) => !p)} aria-pressed={planning}
            className={planning ? 'btn-primary py-1.5 text-xs' : 'btn-secondary py-1.5 text-xs'}
          >
            <Icon name="map" className="h-3.5 w-3.5" /> {planning ? 'Planning route' : 'Plan a route'}{route.length > 0 && ` · ${route.length}`}
          </button>
        </div>
      </div>
      {geoError && <p className="border-b border-amber-100 bg-amber-50 px-5 py-2 text-xs text-amber-800">{geoError}</p>}

      {planning && (
        <div className="border-b border-stone-100 bg-stone-50/70 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-stone-600">
              {stops.length === 0
                ? <>Tick the stops in the list below, or <button type="button" onClick={() => setRoute(pinned.filter((i) => !i.done).slice(0, MAX_STOPS).map((i) => i.id))} className="font-semibold text-brand-700 hover:text-brand-800">add everything shown</button>.</>
                : <>
                  {stops.length} stop{stops.length === 1 ? '' : 's'}
                  {legs.length >= 2 && (onRoad
                    ? <> · <strong className="font-semibold text-stone-900">{formatKm(onRoad.km)}</strong> by road · about {formatDrive(onRoad.minutes)} driving</>
                    : routing ? <> · working out the road route…</>
                    : <> · about {Math.round(routeKm)} km in a straight line <span className="text-stone-400">(road route unavailable)</span></>)}
                  {route.length >= MAX_STOPS && ' · the most Google Maps takes'}
                </>}
            </p>
            <label className="flex items-center gap-2 text-xs text-stone-600">
              <input type="checkbox" checked={fromMe} onChange={(e) => { setFromMe(e.target.checked); if (e.target.checked && !me) locate() }} className="accent-brand-600" />
              Start from my location
            </label>
          </div>
          {stops.length > 0 && (
            <>
              <ol className="mt-2 space-y-1">
                {stops.map((s, n) => (
                  <li key={s.id} className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 text-sm ring-1 ring-stone-200">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-stone-900 text-[11px] font-bold text-white">{n + 1}</span>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium text-stone-800">{s.title}</span>
                      <span className="text-xs text-stone-500"> · {formatDateLong(s.date)}{s.time && ` · ${formatTime(s.time)}`}</span>
                    </span>
                    {legInto(n) && (
                      <span className="shrink-0 text-right text-xs tabular-nums text-stone-500" title={n === 0 ? 'From your location' : `From stop ${n}`}>
                        {formatKm(legInto(n)!.km)} · {formatDrive(legInto(n)!.minutes)}
                      </span>
                    )}
                    <button type="button" onClick={() => move(s.id, -1)} disabled={n === 0} className="btn-icon h-7 w-7 disabled:opacity-30" aria-label="Earlier"><Icon name="arrowUp" className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => move(s.id, 1)} disabled={n === stops.length - 1} className="btn-icon h-7 w-7 disabled:opacity-30" aria-label="Later"><Icon name="arrowDown" className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => toggleStop(s.id)} className="btn-icon h-7 w-7 text-stone-400 hover:text-red-600" aria-label="Remove stop"><Icon name="x" className="h-3.5 w-3.5" /></button>
                  </li>
                ))}
              </ol>
              <div className="mt-2 flex flex-wrap gap-2">
                <a href={routeUrl(stops.map(at), origin)} target="_blank" rel="noreferrer" className="btn-primary py-1.5 text-xs">
                  <Icon name="map" className="h-3.5 w-3.5" /> Open route in Google Maps
                </a>
                {stops.length > 2 && (
                  <button type="button" onClick={() => setRoute(nearestFirst(stops, at, origin).map((s) => s.id))} className="btn-secondary py-1.5 text-xs" title="Nearest stop next, from the start">
                    Shortest order
                  </button>
                )}
                {stops.some((s) => s.time) && (
                  <button type="button" onClick={() => setRoute([...stops].sort((a, b) => (a.date + (a.time ?? '99')).localeCompare(b.date + (b.time ?? '99'))).map((s) => s.id))} className="btn-secondary py-1.5 text-xs">
                    By time
                  </button>
                )}
                <button type="button" onClick={() => setRoute([])} className="btn-secondary py-1.5 text-xs">Clear</button>
              </div>
              {!fromMe && <p className="mt-1.5 text-[11px] text-stone-400">Starts at stop 1.</p>}
              {fromMe && !me && <p className="mt-1.5 text-[11px] text-stone-400">Starts wherever the phone is when the route opens.</p>}
            </>
          )}
        </div>
      )}

      <div className="relative">
        <div ref={el} className="h-[420px] w-full bg-stone-100" />
        {selected && (
          <div className="absolute inset-x-3 bottom-3 z-[500] rounded-2xl border border-stone-200 bg-white p-3 shadow-xl sm:left-auto sm:w-80">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: DIARY_COLOUR[selected.kind] }}>
                  <Icon name={selected.kind === 'visit' ? 'pin' : 'clock'} className="h-3.5 w-3.5" />
                  {selected.date === today() ? 'Today' : formatDateLong(selected.date)}{selected.time && ` · ${formatTime(selected.time)}`}
                </p>
                <p className="mt-0.5 text-sm font-semibold text-stone-900">{selected.title}</p>
                <p className="text-xs text-stone-500">{selected.sub}</p>
                <p className="mt-1 text-xs text-stone-400">
                  {selected.place!.label}{selected.place!.fromProject && ' · the client’s project site'}
                </p>
              </div>
              <button onClick={() => setSelectedId(null)} className="btn-icon -mr-1 -mt-1 h-7 w-7" aria-label="Close"><Icon name="x" className="h-4 w-4" /></button>
            </div>
            <div className={`mt-3 grid gap-2 ${planning ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {planning && (
                <button onClick={() => toggleStop(selected.id)} className="btn-secondary py-1.5 text-xs">
                  {inRoute(selected.id) ? 'Remove stop' : 'Add stop'}
                </button>
              )}
              <button onClick={() => onOpen(selected)} className="btn-secondary py-1.5 text-xs">Open</button>
              <a href={directionsUrl(selected.place!.coords)} target="_blank" rel="noreferrer" className="btn-primary py-1.5 text-xs">
                <Icon name="map" className="h-3.5 w-3.5" /> Directions
              </a>
            </div>
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyState title="Nothing in this range." icon="map" />
      ) : (
        <ul className="divide-y divide-stone-100 border-t border-stone-100">
          {shown.map((i) => (
            <li key={i.id} className={`flex items-center gap-3 px-5 py-2.5 ${i.id === selectedId ? 'bg-brand-50/60' : ''}`}>
              {planning && (
                <input
                  type="checkbox" checked={inRoute(i.id)} disabled={!i.place || (!inRoute(i.id) && route.length >= MAX_STOPS)}
                  onChange={() => toggleStop(i.id)} className="h-4 w-4 shrink-0 accent-brand-600 disabled:opacity-30"
                  aria-label={`Route stop: ${i.title}`} title={i.place ? undefined : 'Not pinned, so it cannot be on a route'}
                />
              )}
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: DIARY_COLOUR[i.kind], opacity: i.place ? 1 : 0.35 }} />
              <button onClick={() => (i.place ? pick(i) : onOpen(i))} className="min-w-0 flex-1 text-left">
                <span className="block truncate text-sm font-medium text-stone-800">
                  {i.done && '✓ '}{i.title}
                </span>
                <span className="block truncate text-xs text-stone-500">
                  {formatDateLong(i.date)}{i.time && ` · ${formatTime(i.time)}`} · {i.place ? i.place.label : <span className="text-amber-700">{i.missing}</span>}
                </span>
              </button>
              {i.place
                ? <Icon name="pin" className="h-4 w-4 shrink-0 text-stone-300" />
                : <button onClick={() => onOpen(i)} className="shrink-0 text-xs font-semibold text-brand-700">Open</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
