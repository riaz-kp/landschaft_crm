import type { jsPDF as JsPDF } from 'jspdf'
import type { Photo } from './pdfImages'

/**
 * The page's boxes and drawings as vector shapes, like the browser's own
 * print-to-PDF: background colours, borders and rounded corners are drawn as
 * paths, and inline SVG (the logo, icons, the contour lines) is converted to
 * PDF paths by svg2pdf. They stay sharp at any zoom. Photos are placed as files
 * of their own (pdfImages.ts), with all the detail they have.
 *
 * Anything that cannot be redrawn faithfully stays in the page's picture:
 * photos that cannot be read, gradients, shadows, transforms, generated content, text the text
 * layer keeps. Such a thing also keeps whatever it sits on in the picture, and
 * nothing it overlaps that is painted before it is drawn over it, so the
 * vector shapes never cover what the picture shows. When nothing is left for
 * the picture, the page is not photographed at all.
 */
export type VectorLayer = {
  /** Whether the page still needs its picture under the shapes. */
  needsPicture: boolean
  /** What the picture shows, for checking. */
  pictured: Element[]
  /** Takes the redrawn boxes and drawings out of the page, so the picture is taken without them. */
  hide(): void
  /** Puts the page back as it was. */
  restore(): void
  /** Draws the shapes on the PDF's current page, over the picture and under the text. */
  draw(pdf: JsPDF): Promise<void>
}

type Rgba = [number, number, number, number]
type Corner = [number, number]
type Corners = [Corner, Corner, Corner, Corner]
type Rect = { left: number; top: number; right: number; bottom: number }

const RASTER_TAGS = new Set(['IMG', 'CANVAS', 'VIDEO', 'IFRAME', 'OBJECT', 'EMBED', 'INPUT', 'TEXTAREA', 'SELECT', 'PICTURE'])
const SIDES = ['Top', 'Right', 'Bottom', 'Left'] as const
const KAPPA = 0.5523

function rgba(colour: string): Rgba {
  const m = colour.match(/rgba?\(([^)]+)\)/)
  if (!m) return [0, 0, 0, 0]
  const [r, g, b, a] = m[1].split(/[,\s/]+/).filter(Boolean).map(Number)
  return [r, g, b, Number.isFinite(a) ? a : 1]
}

const sameColour = (a: Rgba, b: Rgba) => a.every((v, i) => Math.abs(v - b[i]) < 0.01)
const intersects = (a: Rect, b: Rect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

function hasPseudo(el: Element): boolean {
  for (const pseudo of ['::before', '::after']) {
    const content = getComputedStyle(el, pseudo).content
    if (content && content !== 'none' && content !== 'normal') return true
  }
  return false
}

/**
 * A box's shadows: invisible ones are dropped (Tailwind sets several), and a
 * sharp inset ring (no offset or blur, as Tailwind's ring-inset makes) can be
 * drawn as a ring. Anything else must stay in the picture.
 */
function shadowsOf(value: string): { rings: { colour: Rgba; width: number }[]; other: boolean } {
  const rings: { colour: Rgba; width: number }[] = []
  let other = false
  if (value === 'none') return { rings, other }
  for (const shadow of value.split(/,(?![^(]*\))/)) {
    const colour = rgba(shadow)
    if (colour[3] <= 0) continue
    const lengths = shadow.replace(/rgba?\([^)]*\)/, '').match(/-?[\d.]+px/g)?.map(parseFloat) ?? []
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths
    if (/inset/.test(shadow) && !x && !y && !blur && spread > 0) rings.push({ colour, width: spread })
    else other = true
  }
  return { rings, other }
}

/** One corner's radius, [horizontal, vertical], resolved against the box. */
function radius(value: string, width: number, height: number): Corner {
  const parts = value.split(/\s+/).filter(Boolean)
  const size = (v: string | undefined, of: number) => !v ? 0 : v.endsWith('%') ? (parseFloat(v) / 100) * of : parseFloat(v) || 0
  const rx = size(parts[0], width)
  return [rx, parts[1] ? size(parts[1], height) : (parts[0]?.endsWith('%') ? size(parts[0], height) : rx)]
}

/** The four corner radii, shrunk as the browser does when they do not fit. */
function cornersOf(style: CSSStyleDeclaration, width: number, height: number): Corners {
  const c = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
    .map((v) => radius(v, width, height)) as Corners
  const f = Math.min(
    1,
    width / ((c[0][0] + c[1][0]) || Infinity), width / ((c[3][0] + c[2][0]) || Infinity),
    height / ((c[0][1] + c[3][1]) || Infinity), height / ((c[1][1] + c[2][1]) || Infinity),
  )
  return f < 1 ? c.map(([x, y]) => [x * f, y * f]) as Corners : c
}

/** The corners of the edge inside borders of these widths (top, right, bottom, left). */
function insetCorners(c: Corners, [t, r, b, l]: [number, number, number, number]): Corners {
  return [
    [Math.max(0, c[0][0] - l), Math.max(0, c[0][1] - t)],
    [Math.max(0, c[1][0] - r), Math.max(0, c[1][1] - t)],
    [Math.max(0, c[2][0] - r), Math.max(0, c[2][1] - b)],
    [Math.max(0, c[3][0] - l), Math.max(0, c[3][1] - b)],
  ]
}

const rounded = (c: Corners) => c.some(([x, y]) => x > 0.01 || y > 0.01)

/**
 * Everything the page paints in the order the browser paints it, for content
 * without z-index: an element's in-flow descendants first, in tree order, then
 * its positioned descendants, each with all of its own content.
 */
function paintOrder(root: Element, positioned: (el: Element) => boolean): Element[] {
  const out: Element[] = []
  const collect = (top: Element) => {
    out.push(top)
    const later: Element[] = []
    const walk = (el: Element) => {
      for (const child of el.children) {
        if (positioned(child)) later.push(child)
        else { out.push(child); if (!(child instanceof SVGSVGElement)) walk(child) }
      }
    }
    if (!(top instanceof SVGSVGElement)) walk(top)
    for (const el of later) collect(el)
  }
  collect(root)
  return out
}

/** A copy of an inline SVG that carries its look in attributes, which svg2pdf reads. */
function standalone(svg: SVGSVGElement, rect: DOMRect, opacity: number): SVGSVGElement {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const from = [svg, ...svg.querySelectorAll('*')]
  const to = [copy, ...copy.querySelectorAll('*')]
  const px = (v: string) => v.replace(/px/g, '')
  const url = (v: string) => v.replace(/url\("?([^")]*)"?\)/, 'url($1)')
  from.forEach((el, i) => {
    const target = to[i]
    const style = getComputedStyle(el)
    if (style.display === 'none') { target.setAttribute('display', 'none'); return }
    target.removeAttribute('class')
    target.removeAttribute('style')
    target.setAttribute('fill', url(style.fill))
    target.setAttribute('stroke', url(style.stroke))
    target.setAttribute('stroke-width', px(style.strokeWidth))
    target.setAttribute('stroke-linecap', style.strokeLinecap)
    target.setAttribute('stroke-linejoin', style.strokeLinejoin)
    target.setAttribute('stroke-miterlimit', style.strokeMiterlimit)
    target.setAttribute('fill-rule', style.fillRule)
    if (style.strokeDasharray !== 'none') target.setAttribute('stroke-dasharray', px(style.strokeDasharray))
    if (style.fillOpacity !== '1') target.setAttribute('fill-opacity', style.fillOpacity)
    if (style.strokeOpacity !== '1') target.setAttribute('stroke-opacity', style.strokeOpacity)
    if (el !== svg && style.opacity !== '1') target.setAttribute('opacity', style.opacity)
    if (style.visibility !== 'visible') target.setAttribute('visibility', 'hidden')
  })
  copy.setAttribute('width', String(rect.width))
  copy.setAttribute('height', String(rect.height))
  if (opacity < 1) copy.setAttribute('opacity', String(opacity))
  else copy.removeAttribute('opacity')
  return copy
}

/** Whether svg2pdf can draw this SVG as the browser does. */
function convertible(svg: SVGSVGElement): boolean {
  if (getComputedStyle(svg).transform !== 'none') return false
  if (svg.querySelector('text, image, foreignObject, filter, mask')) return false
  for (const use of svg.querySelectorAll('use')) {
    const ref = use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? ''
    if (!ref.startsWith('#') || !svg.querySelector(ref)) return false
  }
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    const style = getComputedStyle(el)
    if (style.filter !== 'none' || style.mixBlendMode !== 'normal' || (el !== svg && style.transform !== 'none' && !el.hasAttribute('transform'))) return false
  }
  return true
}

type Box = {
  el: Element
  rect: Rect
  corners: Corners
  fill?: Rgba
  /** Border widths, top, right, bottom, left. */
  widths: [number, number, number, number]
  colours: [Rgba, Rgba, Rgba, Rgba]
  styles: [string, string, string, string]
  /** Sharp inset rings, drawn inside the border. */
  rings: { colour: Rgba; width: number }[]
}

type Clip = { rect: Rect; corners: Corners }
type Item = { kind: 'box'; box: Box; opacity: number; clips: Clip[] }
  | { kind: 'svg'; svg: SVGSVGElement; rect: DOMRect; opacity: number; clips: Clip[] }
  | { kind: 'photo'; img: HTMLElement; photo: Photo; rect: Rect; opacity: number; clips: Clip[] }

/** Where a photo lands in its box, by its object-fit and object-position; it may stick out, to be cut off. */
function fitted(box: Rect, photo: Photo, style: CSSStyleDeclaration): Rect {
  const w = box.right - box.left
  const h = box.bottom - box.top
  const fills = [w / photo.width, h / photo.height]
  const scale = style.objectFit === 'cover' ? Math.max(...fills)
    : style.objectFit === 'contain' ? Math.min(...fills)
    : null
  if (scale === null) return box
  const width = photo.width * scale
  const height = photo.height * scale
  const [px = '50%', py = '50%'] = style.objectPosition.split(/\s+/)
  const offset = (v: string, room: number) => v.endsWith('%') ? (parseFloat(v) / 100) * room : parseFloat(v) || 0
  const left = box.left + offset(px, w - width)
  const top = box.top + offset(py, h - height)
  return { left, top, right: left + width, bottom: top + height }
}

/** The page's boxes and drawings that can be redrawn as vector shapes; the page must be at its printed size. */
export function vectorLayer(page: HTMLElement, pageW: number, pageH: number, pdfW: number, pdfH: number, keptText: Element[], photos: Map<Element, Photo>): VectorLayer {
  const origin = page.getBoundingClientRect()
  const sx = pdfW / pageW
  const sy = pdfH / pageH
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (el: Element) => {
    let style = styles.get(el)
    if (!style) { style = getComputedStyle(el); styles.set(el, style) }
    return style
  }
  const positioned = (el: Element) => el !== page && styleOf(el).position !== 'static'
  const order = paintOrder(page, positioned)
  const rank = new Map(order.map((el, i) => [el, i]))

  // What must stay in the picture: things that cannot be redrawn, with everything inside them.
  const raster = new Set<Element>()
  const rasterTree = (el: Element) => { raster.add(el); for (const child of el.querySelectorAll('*')) raster.add(child) }
  for (const el of keptText) if (page.contains(el)) raster.add(el)
  for (const el of order) {
    if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) continue
    const style = styleOf(el)
    if (style.display === 'none') continue
    if (el instanceof SVGSVGElement) {
      if (!convertible(el)) rasterTree(el)
      continue
    }
    const placed = photos.has(el) && ['fill', 'cover', 'contain'].includes(style.objectFit)
    if (RASTER_TAGS.has(el.tagName) && !placed) { rasterTree(el); continue }
    if ((el !== page && style.transform !== 'none') || style.filter !== 'none' || style.mixBlendMode !== 'normal'
      || style.clipPath !== 'none' || (style.maskImage && style.maskImage !== 'none') || style.zIndex !== 'auto') {
      rasterTree(el)
      continue
    }
    const shadow = el !== page && shadowsOf(style.boxShadow).other
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0
    const decorated = style.textDecorationLine !== 'none' && [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
    if (style.backgroundImage !== 'none' || shadow || outline || decorated || hasPseudo(el)
      // An inline box broken over lines is painted a piece per line, which is not redrawn.
      || (style.display === 'inline' && (rgba(style.backgroundColor)[3] > 0 || SIDES.some((side) => parseFloat(style[`border${side}Width`]) > 0)) && el.getClientRects().length > 1)) raster.add(el)
  }

  // Each box's paint, and whether it can be drawn as paths.
  const boxes = new Map<Element, Box>()
  const painted = new Set<Element>()
  for (const el of order) {
    if (el instanceof SVGElement) {
      if (el instanceof SVGSVGElement && styleOf(el).display !== 'none' && styleOf(el).visibility === 'visible') painted.add(el)
      continue
    }
    const style = styleOf(el)
    if (style.display === 'none' || style.display === 'contents' || style.visibility !== 'visible') continue
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const bg = rgba(style.backgroundColor)
    const widths = SIDES.map((s) => parseFloat(style[`border${s}Width`]) || 0) as Box['widths']
    const colours = SIDES.map((s) => rgba(style[`border${s}Color`])) as Box['colours']
    const sides = SIDES.map((s) => style[`border${s}Style`]) as Box['styles']
    const bordered = widths.some((w, i) => w > 0 && colours[i][3] > 0 && sides[i] !== 'none' && sides[i] !== 'hidden')
    const { rings } = shadowsOf(style.boxShadow)
    if (bg[3] <= 0 && !bordered && !rings.length) {
      if (photos.has(el)) painted.add(el)
      else if (raster.has(el) && (style.backgroundImage !== 'none' || style.boxShadow !== 'none' || RASTER_TAGS.has(el.tagName))) painted.add(el)
      continue
    }
    painted.add(el)
    const rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    const corners = cornersOf(style, r.width, r.height)
    const box: Box = { el, rect, corners, fill: bg[3] > 0 ? bg : undefined, widths, colours, styles: sides, rings: el === page ? [] : rings }
    const visible = widths.map((w, i) => w > 0 && colours[i][3] > 0 && sides[i] !== 'none' && sides[i] !== 'hidden')
    const fancy = sides.some((s, i) => visible[i] && s !== 'solid' && s !== 'dashed' && s !== 'dotted')
    const dashed = sides.some((s, i) => visible[i] && s !== 'solid')
    const oneColour = colours.every((c, i) => !visible[i] || sameColour(c, colours[visible.indexOf(true)]))
    const clipped = style.backgroundClip !== 'border-box' && bg[3] > 0 && bordered
    if (fancy || clipped || (rounded(corners) && bordered && (dashed || !oneColour))) raster.add(el)
    boxes.set(el, box)
  }

  // A thing kept in the picture keeps what it sits on there too.
  const block = (el: Element) => {
    for (let node: Element | null = el; node && page.contains(node); node = node.parentElement) {
      if (node !== el && raster.has(node)) break
      raster.add(node)
    }
  }
  for (const el of [...raster]) block(el)

  // Nothing is drawn over a thing the picture shows on top of it.
  const rectOf = (el: Element): Rect => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  }
  for (let changed = true; changed;) {
    changed = false
    // Text is painted after the boxes around it, so text kept in the picture is above them all.
    const kept = keptText.filter((el) => page.contains(el)).map((el) => ({ el, rect: rectOf(el), rank: Infinity }))
    const above = [...painted].filter((el) => raster.has(el)).map((el) => ({ el, rect: rectOf(el), rank: rank.get(el) ?? -1 })).concat(kept)
    for (const el of painted) {
      if (raster.has(el)) continue
      const mine = rectOf(el)
      const at = rank.get(el) ?? -1
      if (above.some((r) => r.rank > at && !r.el.contains(el) && !el.contains(r.el) && intersects(mine, r.rect))) {
        block(el)
        changed = true
      }
    }
  }

  // The vector shapes, in paint order, each clipped by the boxes that cut it off.
  const clipsOf = (el: Element, rect: Rect) => {
    const clips: { rect: Rect; corners: Corners }[] = []
    for (let node = el.parentElement; node && node !== page; node = node.parentElement) {
      const style = styleOf(node)
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
      const r = node.getBoundingClientRect()
      const [t, rt, b, l] = SIDES.map((s) => parseFloat(style[`border${s}Width`]) || 0)
      const inner = { left: r.left + l, top: r.top + t, right: r.right - rt, bottom: r.bottom - b }
      const corners = insetCorners(cornersOf(style, r.width, r.height), [t, rt, b, l])
      const inside = rect.left >= inner.left - 0.5 && rect.top >= inner.top - 0.5 && rect.right <= inner.right + 0.5 && rect.bottom <= inner.bottom + 0.5
      if (!inside || rounded(corners)) clips.push({ rect: inner, corners })
    }
    return clips
  }
  const opacityOf = (el: Element) => {
    let opacity = 1
    for (let node: Element | null = el; node && node !== page.parentElement; node = node.parentElement) opacity *= Number(styleOf(node).opacity) || 0
    return opacity
  }
  const items: Item[] = []
  for (const el of order) {
    if (!painted.has(el) || raster.has(el)) continue
    const opacity = opacityOf(el)
    if (opacity <= 0.01) continue
    if (el instanceof SVGSVGElement) {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) items.push({ kind: 'svg', svg: el, rect, opacity, clips: clipsOf(el, rect) })
    } else {
      const box = boxes.get(el)
      if (box) items.push({ kind: 'box', box, opacity, clips: clipsOf(el, box.rect) })
      const photo = photos.get(el)
      if (photo && el instanceof HTMLElement) {
        // The photo fills the box inside its border and padding, rounded like it.
        const style = styleOf(el)
        const r = el.getBoundingClientRect()
        const edges = SIDES.map((s) => (parseFloat(style[`border${s}Width`]) || 0) + (parseFloat(style[`padding${s}`]) || 0)) as Box['widths']
        const inner = { left: r.left + edges[3], top: r.top + edges[0], right: r.right - edges[1], bottom: r.bottom - edges[2] }
        if (inner.right <= inner.left || inner.bottom <= inner.top) continue
        const own = { rect: inner, corners: insetCorners(cornersOf(style, r.width, r.height), edges) }
        items.push({ kind: 'photo', img: el, photo, rect: fitted(inner, photo, style), opacity, clips: [...clipsOf(el, inner), own] })
      }
    }
  }

  const pictured = [...painted].filter((el) => raster.has(el))
  const needsPicture = keptText.some((el) => page.contains(el)) || pictured.length > 0
  const saved = new Map<Element, string | null>()

  return {
    needsPicture,
    pictured,
    hide() {
      for (const item of items) {
        const el = item.kind === 'svg' ? item.svg : item.kind === 'photo' ? item.img : item.box.el
        if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue
        // A photo with a border is here twice; what it had first is what it gets back.
        if (!saved.has(el)) saved.set(el, el.getAttribute('style'))
        if (item.kind !== 'box') {
          el.style.setProperty('visibility', 'hidden', 'important')
        } else {
          el.style.setProperty('background-color', 'transparent', 'important')
          el.style.setProperty('border-color', 'transparent', 'important')
          if (item.box.rings.length) el.style.setProperty('box-shadow', 'none', 'important')
        }
      }
    },
    restore() {
      for (const [el, style] of saved) {
        if (style === null) el.removeAttribute('style')
        else el.setAttribute('style', style)
      }
      saved.clear()
    },
    async draw(pdf) {
      if (!items.length) return
      const { svg2pdf } = await import('svg2pdf.js')
      const X = (px: number) => (px - origin.left) * sx
      const Y = (px: number) => (px - origin.top) * sy
      const GState = (pdf as unknown as { GState: new (o: object) => unknown }).GState
      const setOpacity = (fill: number, stroke = fill) => pdf.setGState(new GState({ opacity: fill, 'stroke-opacity': stroke }) as never)

      /** A rectangle with elliptical corners as a path, in page pixels. */
      const path = (r: Rect, c: Corners) => {
        const [tl, tr, br, bl] = c
        pdf.moveTo(X(r.left + tl[0]), Y(r.top))
        pdf.lineTo(X(r.right - tr[0]), Y(r.top))
        if (tr[0] || tr[1]) pdf.curveTo(X(r.right - tr[0] * (1 - KAPPA)), Y(r.top), X(r.right), Y(r.top + tr[1] * (1 - KAPPA)), X(r.right), Y(r.top + tr[1]))
        pdf.lineTo(X(r.right), Y(r.bottom - br[1]))
        if (br[0] || br[1]) pdf.curveTo(X(r.right), Y(r.bottom - br[1] * (1 - KAPPA)), X(r.right - br[0] * (1 - KAPPA)), Y(r.bottom), X(r.right - br[0]), Y(r.bottom))
        pdf.lineTo(X(r.left + bl[0]), Y(r.bottom))
        if (bl[0] || bl[1]) pdf.curveTo(X(r.left + bl[0] * (1 - KAPPA)), Y(r.bottom), X(r.left), Y(r.bottom - bl[1] * (1 - KAPPA)), X(r.left), Y(r.bottom - bl[1]))
        pdf.lineTo(X(r.left), Y(r.top + tl[1]))
        if (tl[0] || tl[1]) pdf.curveTo(X(r.left), Y(r.top + tl[1] * (1 - KAPPA)), X(r.left + tl[0] * (1 - KAPPA)), Y(r.top), X(r.left + tl[0]), Y(r.top))
        pdf.close()
      }
      const polygon = (points: [number, number][]) => {
        pdf.moveTo(X(points[0][0]), Y(points[0][1]))
        for (const [x, y] of points.slice(1)) pdf.lineTo(X(x), Y(y))
        pdf.close()
      }

      const drawBox = (box: Box, opacity: number) => {
        const { rect: r, corners: c, widths: [t, rt, b, l], colours, styles } = box
        if (box.fill) {
          pdf.setFillColor(box.fill[0], box.fill[1], box.fill[2])
          setOpacity(box.fill[3] * opacity)
          path(r, c)
          pdf.fill()
        }
        // An inset ring sits inside the border, over the background.
        let edge = { left: r.left + l, top: r.top + t, right: r.right - rt, bottom: r.bottom - b }
        let edgeCorners = insetCorners(c, [t, rt, b, l])
        for (const ring of box.rings) {
          const inner = { left: edge.left + ring.width, top: edge.top + ring.width, right: edge.right - ring.width, bottom: edge.bottom - ring.width }
          const innerCorners = insetCorners(edgeCorners, [ring.width, ring.width, ring.width, ring.width])
          pdf.setFillColor(ring.colour[0], ring.colour[1], ring.colour[2])
          setOpacity(ring.colour[3] * opacity)
          path(edge, edgeCorners)
          if (inner.right > inner.left && inner.bottom > inner.top) path(inner, innerCorners)
          pdf.fillEvenOdd()
          edge = inner
          edgeCorners = innerCorners
        }
        const visible = [t, rt, b, l].map((w, i) => w > 0 && colours[i][3] > 0 && styles[i] !== 'none' && styles[i] !== 'hidden')
        if (!visible.some(Boolean)) return
        const solid = visible.every((v, i) => !v || styles[i] === 'solid')
        const first = colours[visible.indexOf(true)]
        const oneColour = colours.every((col, i) => !visible[i] || sameColour(col, first))
        if (solid && oneColour) {
          // The ring between the outer edge and the padding edge, filled.
          const w = visible.map((v, i) => (v ? [t, rt, b, l][i] : 0))
          const inner = { left: r.left + w[3], top: r.top + w[0], right: r.right - w[1], bottom: r.bottom - w[2] }
          const ic = insetCorners(c, w as Box['widths'])
          pdf.setFillColor(first[0], first[1], first[2])
          setOpacity(first[3] * opacity)
          path(r, c)
          if (inner.right > inner.left && inner.bottom > inner.top) path(inner, ic)
          pdf.fillEvenOdd()
          return
        }
        // Square corners: each side on its own, mitred where they meet.
        const sidesAt: [number, number][][] = [
          [[r.left, r.top], [r.right, r.top], [r.right - rt, r.top + t], [r.left + l, r.top + t]],
          [[r.right, r.top], [r.right, r.bottom], [r.right - rt, r.bottom - b], [r.right - rt, r.top + t]],
          [[r.right, r.bottom], [r.left, r.bottom], [r.left + l, r.bottom - b], [r.right - rt, r.bottom - b]],
          [[r.left, r.bottom], [r.left, r.top], [r.left + l, r.top + t], [r.left + l, r.bottom - b]],
        ]
        const lines: [number, number, number, number][] = [
          [r.left, r.top + t / 2, r.right, r.top + t / 2],
          [r.right - rt / 2, r.top, r.right - rt / 2, r.bottom],
          [r.right, r.bottom - b / 2, r.left, r.bottom - b / 2],
          [r.left + l / 2, r.bottom, r.left + l / 2, r.top],
        ]
        visible.forEach((v, i) => {
          if (!v) return
          const [cr, cg, cb, ca] = colours[i]
          setOpacity(ca * opacity)
          if (styles[i] === 'solid') {
            pdf.setFillColor(cr, cg, cb)
            polygon(sidesAt[i])
            pdf.fill()
          } else {
            const w = [t, rt, b, l][i]
            const unit = w * sx
            pdf.setDrawColor(cr, cg, cb)
            pdf.setLineWidth(unit)
            pdf.setLineCap(styles[i] === 'dotted' ? 'round' : 'butt')
            pdf.setLineDashPattern(styles[i] === 'dotted' ? [0, unit * 2] : [unit * 3, unit * 3], 0)
            const [x1, y1, x2, y2] = lines[i]
            pdf.moveTo(X(x1), Y(y1))
            pdf.lineTo(X(x2), Y(y2))
            pdf.stroke()
            pdf.setLineDashPattern([], 0)
            pdf.setLineCap('butt')
          }
        })
      }

      // svg2pdf reads the copies from the document, out of sight.
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden;'
      document.body.append(host)
      try {
        for (const item of items) {
          pdf.saveGraphicsState()
          for (const clip of item.clips) {
            path(clip.rect, clip.corners)
            pdf.clip()
            pdf.discardPath()
          }
          if (item.kind === 'box') {
            drawBox(item.box, item.opacity)
          } else if (item.kind === 'photo') {
            const { photo, rect: r } = item
            setOpacity(item.opacity)
            pdf.addImage(photo.data, photo.format, X(r.left), Y(r.top), (r.right - r.left) * sx, (r.bottom - r.top) * sy, photo.key, 'FAST')
          } else {
            const copy = standalone(item.svg, item.rect, item.opacity)
            host.append(copy)
            await svg2pdf(copy, pdf, { x: X(item.rect.left), y: Y(item.rect.top), width: item.rect.width * sx, height: item.rect.height * sy })
            copy.remove()
          }
          pdf.restoreGraphicsState()
        }
      } finally {
        host.remove()
        setOpacity(1)
      }
    },
  }
}
