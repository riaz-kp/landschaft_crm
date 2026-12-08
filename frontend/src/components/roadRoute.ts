import type { LatLng } from '../domain/types'

/** A driving route along the roads, as the route planner draws it. */
export interface RoadRoute {
  /** The whole route. */
  km: number
  minutes: number
  /** One per hop between consecutive points: point 0 → 1, 1 → 2 … */
  legs: { km: number; minutes: number }[]
  /** The line to draw, as [lat, lng]. */
  line: [number, number][]
}

// The public OSRM server: free road routing on OpenStreetMap data, no key. It
// asks for light use, so answers are kept for the session and a route is only
// asked for once the stops stop changing.
const OSRM = 'https://router.project-osrm.org/route/v1/driving/'
const cache = new Map<string, RoadRoute>()

const keyOf = (points: LatLng[]) => points.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';')

/**
 * The driving route through the points in order, or undefined when the
 * routing service cannot be reached or finds no road between them.
 */
export async function roadRoute(points: LatLng[], signal?: AbortSignal): Promise<RoadRoute | undefined> {
  if (points.length < 2) return undefined
  const key = keyOf(points)
  const hit = cache.get(key)
  if (hit) return hit
  try {
    const res = await fetch(`${OSRM}${key}?overview=full&geometries=geojson&steps=false`, { signal })
    if (!res.ok) return undefined
    const body = await res.json() as {
      code: string
      routes?: { distance: number; duration: number; legs: { distance: number; duration: number }[]; geometry: { coordinates: [number, number][] } }[]
    }
    const r = body.code === 'Ok' ? body.routes?.[0] : undefined
    if (!r) return undefined
    const route: RoadRoute = {
      km: r.distance / 1000,
      minutes: r.duration / 60,
      legs: r.legs.map((l) => ({ km: l.distance / 1000, minutes: l.duration / 60 })),
      line: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
    }
    cache.set(key, route)
    return route
  } catch {
    return undefined
  }
}

/** "45 min", "2 h 10 min". */
export function formatDrive(minutes: number): string {
  const m = Math.max(1, Math.round(minutes))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** "8.4 km" under 10 km, whole km above. */
export function formatKm(km: number): string {
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`
}
