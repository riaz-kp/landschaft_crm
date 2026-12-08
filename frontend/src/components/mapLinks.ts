import type { LatLng } from '../domain/types'

/** Turn-by-turn directions from wherever the phone is — to the pin, or to a place name when there is none. */
export function directionsUrl(to: LatLng | string): string {
  const destination = typeof to === 'string' ? encodeURIComponent(to) : `${to.lat},${to.lng}`
  return `https://www.google.com/maps/dir/?api=1&destination=${destination}`
}

/** A Google Maps link to a pinned spot. */
export function placeLink(at: LatLng): string {
  return `https://www.google.com/maps/search/?api=1&query=${at.lat},${at.lng}`
}

/** A site that has not been pinned yet, looked up by its name. */
export function placeSearchUrl(place: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`
}

/** What a pasted Google or Apple Maps link (or typed coordinates) points at: a spot, or only a place name to search for. */
export type ParsedMapLink = { coords: LatLng } | { query: string }

/**
 * Short share links that must be expanded before they can be read: "Share" in
 * the Google Maps app (maps.app.goo.gl/…) and in Apple Maps (maps.apple/p/…).
 */
export function isShortMapLink(text: string): boolean {
  return /^(https?:\/\/)?(maps\.app\.goo\.gl\/|goo\.gl\/maps\/|g\.co\/kgs\/|maps\.apple\/p\/|maps\.apple\.com\/p\/)/i.test(text.trim())
}

/** An Apple Maps link, full or short. Its pin is used like any other; the CRM's own links are always Google Maps. */
export function isAppleMapLink(text: string): boolean {
  return /^(https?:\/\/)?(maps\.apple\.com|maps\.apple)(\/|$|\?)/i.test(text.trim())
}

const valid = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)

/** "10.1234, 76.5678" (optionally "loc:" in front), as Google puts in q=, ll= and destination=. */
function decimalPair(text: string): LatLng | undefined {
  const m = text.match(/^\s*(?:loc:)?\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/)
  if (!m) return undefined
  const at = { lat: Number(m[1]), lng: Number(m[2]) }
  return valid(at.lat, at.lng) ? at : undefined
}

/** 10°09'47.5"N 76°38'28.7"E — how Google names a dropped pin. */
function dmsPair(text: string): LatLng | undefined {
  const part = String.raw`(\d{1,3})°\s*(\d{1,2})['′]\s*(\d{1,2}(?:\.\d+)?)["″]?\s*([NSEW])`
  const m = text.match(new RegExp(`${part}\\s*,?\\s*${part}`, 'i'))
  if (!m) return undefined
  const value = (d: string, mi: string, s: string, h: string) =>
    (Number(d) + Number(mi) / 60 + Number(s) / 3600) * (/[SW]/i.test(h) ? -1 : 1)
  const a = value(m[1], m[2], m[3], m[4])
  const b = value(m[5], m[6], m[7], m[8])
  const at = /[NS]/i.test(m[4]) ? { lat: a, lng: b } : { lat: b, lng: a }
  return valid(at.lat, at.lng) ? at : undefined
}

/**
 * Reads the spot out of a Google Maps link: the place's own pin (!3d…!4d…)
 * first, then the q / ll / destination parameters, then the map's centre
 * (@lat,lng). Apple Maps links work too (coordinate= / ll= / daddr=, as in
 * maps.apple.com/place?coordinate=10.93,75.92&name=…). Plain coordinates typed
 * or pasted work too. A link that names a place but carries no coordinates
 * gives its name (or Apple's address), to search for instead.
 */
export function parseMapLink(input: string): ParsedMapLink | undefined {
  const text = input.trim()
  if (!text) return undefined
  const plain = decimalPair(text) ?? dmsPair(decodeURIComponent(text.replace(/\+/g, ' ')))
  if (plain && !/^https?:/i.test(text)) return { coords: plain }

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return plain ? { coords: plain } : undefined
  }
  const full = decodeURIComponent(url.href)

  const pin = full.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/)
  if (pin && valid(Number(pin[1]), Number(pin[2]))) return { coords: { lat: Number(pin[1]), lng: Number(pin[2]) } }

  for (const key of ['coordinate', 'q', 'query', 'll', 'sll', 'destination', 'daddr', 'center']) {
    const value = url.searchParams.get(key)
    const at = value ? decimalPair(value) ?? dmsPair(value) : undefined
    if (at) return { coords: at }
  }

  // /maps/place/10.1,76.2 or /maps/search/10.1,+76.2 or a dropped pin's name in the path.
  const segment = full.match(/\/maps\/(?:place|search|dir\/[^/]*)\/([^/@?]+)/)
  const named = segment ? segment[1].replace(/\+/g, ' ') : undefined
  const fromPath = named ? decimalPair(named) ?? dmsPair(named) : undefined
  if (fromPath) return { coords: fromPath }

  const centre = full.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)
  if (centre && valid(Number(centre[1]), Number(centre[2]))) return { coords: { lat: Number(centre[1]), lng: Number(centre[2]) } }

  const q = url.searchParams.get('q') ?? url.searchParams.get('query') ?? named
    ?? url.searchParams.get('address') ?? url.searchParams.get('name')
  if (q?.trim()) return { query: q.trim() }
  return undefined
}

/**
 * Directions through several stops in order, in Google Maps. Without an
 * origin the route starts wherever the phone is. Google takes up to nine
 * stops between the start and the last one.
 */
export function routeUrl(stops: LatLng[], origin?: LatLng): string {
  const pt = (p: LatLng) => `${p.lat},${p.lng}`
  const params = new URLSearchParams({ api: '1', travelmode: 'driving', destination: pt(stops[stops.length - 1]) })
  if (origin) params.set('origin', pt(origin))
  if (stops.length > 1) params.set('waypoints', stops.slice(0, -1).map(pt).join('|'))
  return `https://www.google.com/maps/dir/?${params}`
}

/** Straight-line distance in km, for ordering stops and a rough total. */
export function kmBetween(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(h))
}

/** The stops in the order that visits the nearest one next, from the start. */
export function nearestFirst<T>(stops: T[], at: (s: T) => LatLng, start?: LatLng): T[] {
  const left = [...stops]
  const out: T[] = []
  let here = start ?? (left[0] && at(left[0]))
  while (left.length) {
    let best = 0
    for (let i = 1; i < left.length; i++) if (kmBetween(here!, at(left[i])) < kmBetween(here!, at(left[best]))) best = i
    const [next] = left.splice(best, 1)
    out.push(next)
    here = at(next)
  }
  return out
}
