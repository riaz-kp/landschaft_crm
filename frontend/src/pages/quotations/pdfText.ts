import type { jsPDF as JsPDF } from 'jspdf'

/**
 * The text of a document page, written into the PDF as real text instead of as
 * part of the page's picture, so it stays sharp at any zoom (and can be
 * selected and searched) like a PDF printed from the browser.
 *
 * Each word is measured where the browser laid it out and drawn there in the
 * same font file, so lines, wrapping and alignment are the browser's own. Text
 * this cannot reproduce faithfully stays in the picture: other fonts (e.g.
 * Malayalam), characters a font lacks, generated text (::before, list
 * markers), SVG text and text cut off by a line clamp. A line cut off with an
 * ellipsis is cut at the same character, with the ellipsis drawn after it.
 */

/** The font files under /pdf-fonts, by family as the page names it. */
const FAMILIES: Record<string, { file: string; weights: number[]; italic: number[] }> = {
  inter: { file: 'Inter', weights: [400, 500, 600, 700, 800], italic: [400, 500, 600, 700] },
  'plus jakarta sans': { file: 'PlusJakartaSans', weights: [500, 600, 700, 800], italic: [] },
}

type Op = {
  text: string
  font: string
  x: number; y: number // mm, y on the baseline
  size: number // pt
  width: number // mm, as laid out by the browser
  /** A single character in a cell of its own (tabular figures): centred in it. */
  cell: boolean
  charSpace: number // mm
  rgb: [number, number, number]
  opacity: number
}

export type TextLayer = {
  /** Draws the text over the page's picture, on the PDF's current page. */
  draw(pdf: JsPDF): void
  /** Takes the drawn text out of the page, so the picture is taken without it. */
  hide(): void
  /** Puts the page back as it was. */
  restore(): void
  /** Elements whose text stays in the picture (generated, clamped or in a font the PDF lacks). */
  kept: Element[]
}

const fontFiles = new Map<string, Promise<string | null>>()

/** The font as base64, loaded once per visit; null when it cannot be loaded. */
function loadFont(file: string): Promise<string | null> {
  let font = fontFiles.get(file)
  if (!font) {
    font = fetch(`/pdf-fonts/${file}.ttf`)
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .then((buffer) => (buffer ? toBase64(new Uint8Array(buffer)) : null))
      .catch(() => null)
    fontFiles.set(file, font)
  }
  return font
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** The nearest font file the browser would also have picked for this text. */
function fontFor(style: CSSStyleDeclaration): string | null {
  const first = style.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '').toLowerCase()
  const family = FAMILIES[first]
  if (!family) return null
  const italic = style.fontStyle !== 'normal' && family.italic.length > 0
  const weights = italic ? family.italic : family.weights
  const wanted = Number(style.fontWeight) || 400
  const weight = weights.reduce((best, w) => (Math.abs(w - wanted) < Math.abs(best - wanted) ? w : best))
  return `${family.file}-${weight}${italic ? 'i' : ''}`
}

/**
 * Characters both font families have: Latin letters, punctuation, ₹ and a few
 * signs. Text with anything else (Malayalam, emoji) stays in the picture.
 */
const SUPPORTED = /^[\s\u0021-\u007E\u00A0-\u017F\u2010-\u2027\u2030-\u203A\u2122\u20B9\u2212]*$/

const colours = new Map<string, [number, number, number, number]>()
let colourCanvas: CanvasRenderingContext2D | null = null

/** Any CSS colour as RGB and alpha, read back from a one-pixel canvas. */
function rgba(colour: string): [number, number, number, number] {
  let found = colours.get(colour)
  if (!found) {
    colourCanvas ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    if (!colourCanvas) return [0, 0, 0, 1]
    colourCanvas.clearRect(0, 0, 1, 1)
    colourCanvas.fillStyle = colour
    colourCanvas.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = colourCanvas.getImageData(0, 0, 1, 1).data
    found = a ? [r, g, b, a / 255] : [0, 0, 0, 0]
    colours.set(colour, found)
  }
  return found
}

function transform(text: string, how: string): string {
  if (how === 'uppercase') return text.toUpperCase()
  if (how === 'lowercase') return text.toLowerCase()
  if (how === 'capitalize') return text.replace(/(^|\s)(\S)/g, (_, space: string, first: string) => space + first.toUpperCase())
  return text
}

function hasGeneratedText(el: Element): boolean {
  for (const pseudo of ['::before', '::after']) {
    const content = getComputedStyle(el, pseudo).content
    if (content && content !== 'none' && content !== 'normal' && content !== '""' && content !== "''") return true
  }
  const style = getComputedStyle(el)
  return style.display === 'list-item' && style.listStyleType !== 'none'
}

/** Whether the element's text is cut short after a number of lines. */
function isClamped(el: Element, page: HTMLElement): boolean {
  for (let node: Element | null = el; node && node !== page; node = node.parentElement) {
    const { webkitLineClamp: clamp } = getComputedStyle(node)
    if (clamp && clamp !== 'none') return true
  }
  return false
}

/** The line this text is on, when it is too long for its box and ends in an ellipsis there. */
function cutLine(el: Element, page: HTMLElement): HTMLElement | null {
  for (let node: Element | null = el; node && node !== page; node = node.parentElement) {
    if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === 'ellipsis') return node
  }
  return null
}

/** The element's own opacity times its ancestors' up to the page. */
function opacityOf(el: Element, page: HTMLElement): number {
  let opacity = 1
  for (let node: Element | null = el; node && node !== page.parentElement; node = node.parentElement) {
    opacity *= Number(getComputedStyle(node).opacity) || 0
  }
  return opacity
}

/**
 * The page's text, measured where the browser laid it out. The page must be at
 * its printed size (no zoom) while this runs. Fonts it needs are loaded here.
 */
export async function textLayer(page: HTMLElement, pageW: number, pageH: number, pdfW: number, pdfH: number): Promise<TextLayer> {
  const box = page.getBoundingClientRect()
  const sx = pdfW / pageW
  const sy = pdfH / pageH
  const ptPerPx = sx * (72 / 25.4)

  // Elements whose own text is drawn, and those whose text must stay in the picture.
  const owners = new Map<Element, Text[]>()
  const keep = new Set<Element>()
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!node.data.trim()) continue
    const el = node.parentElement
    if (!el || el instanceof SVGElement || el.closest('svg, textarea, select, input')) continue
    const list = owners.get(el)
    if (list) list.push(node)
    else owners.set(el, [node])
  }
  // Generated text inherits the colour too, so it is kept visible wherever it is.
  for (const el of page.querySelectorAll('*')) {
    if (!(el instanceof SVGElement) && hasGeneratedText(el)) keep.add(el)
  }

  const wanted = new Map<Element, { style: CSSStyleDeclaration; font: string }>()
  for (const el of owners.keys()) {
    const style = getComputedStyle(el)
    const font = fontFor(style)
    const supported = (owners.get(el) ?? []).every((node) => SUPPORTED.test(node.data))
    if (!font || !supported || keep.has(el) || style.visibility !== 'visible' || isClamped(el, page)) keep.add(el)
    else wanted.set(el, { style, font })
  }

  // Lines that end in an ellipsis, with all the elements whose text is on them.
  const lines = new Map<HTMLElement, { owners: Element[]; style: CSSStyleDeclaration; font: string | null }>()
  for (const el of owners.keys()) {
    const line = cutLine(el, page)
    if (!line) continue
    const found = lines.get(line)
    if (found) { found.owners.push(el); continue }
    const style = getComputedStyle(line)
    lines.set(line, { owners: [el], style, font: fontFor(style) })
  }

  const fonts = new Map<string, string>()
  const needed = [...wanted.values(), ...lines.values()].map((w) => w.font).filter((font) => font !== null)
  await Promise.all([...new Set(needed)].map(async (font) => {
    const data = await loadFont(font)
    if (data) fonts.set(font, data)
  }))

  // Where the baseline sits below the top of a line of text, per font and size.
  const baselines = new Map<string, number>()
  const baselineOf = (el: Element, style: CSSStyleDeclaration, font: string): number => {
    const key = `${font}|${style.fontSize}`
    let offset = baselines.get(key)
    if (offset === undefined) {
      const probe = document.createElement('span')
      probe.style.cssText = `font:${style.fontStyle} ${style.fontWeight} ${style.fontSize}/1 ${style.fontFamily};position:absolute;left:0;top:0;white-space:nowrap;`
      probe.textContent = 'Hg'
      const mark = document.createElement('span')
      mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;'
      probe.append(mark)
      el.append(probe)
      const range = document.createRange()
      range.selectNodeContents(probe.firstChild as Text)
      offset = mark.getBoundingClientRect().bottom - range.getBoundingClientRect().top
      probe.remove()
      baselines.set(key, offset)
    }
    return offset
  }

  const ops: Op[] = []
  const drawn: HTMLElement[] = []
  const range = document.createRange()

  // Where each of those lines is cut: at the first character that leaves no room for the ellipsis.
  const cuts = new Map<Element, number>()
  for (const [line, { owners: parts, style, font }] of lines) {
    // A line is drawn whole or stays in the picture whole.
    if (!font || !fonts.has(font) || parts.some((el) => !fonts.has(wanted.get(el)?.font ?? ''))) {
      for (const el of parts) { keep.add(el); wanted.delete(el) }
      continue
    }
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;'
    probe.textContent = '…'
    line.append(probe)
    const width = probe.getBoundingClientRect().width
    probe.remove()
    const edge = line.getBoundingClientRect().right - (parseFloat(style.borderRightWidth) || 0) - (parseFloat(style.paddingRight) || 0)
    let cut: DOMRect | null = null
    for (const node of parts.flatMap((el) => owners.get(el) ?? [])) {
      for (let i = 0; i < node.data.length; i++) {
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const rect = range.getBoundingClientRect()
        if (rect.right > edge - width + 0.05 && (!cut || rect.left < cut.left)) cut = rect
      }
    }
    if (!cut) continue
    for (const el of parts) cuts.set(el, cut.left)
    const [r, g, b, alpha] = rgba(style.color)
    ops.push({
      text: '…', font, size: parseFloat(style.fontSize) * ptPerPx, charSpace: 0, rgb: [r, g, b], opacity: alpha * opacityOf(line, page), cell: false,
      x: (cut.left - box.left) * sx, y: (cut.top - box.top + baselineOf(line, style, font)) * sy, width: width * sx,
    })
    drawn.push(line)
  }

  for (const [el, { style, font }] of wanted) {
    if (!fonts.has(font)) { keep.add(el); continue }
    const cut = cuts.get(el) ?? Infinity
    const [r, g, b, alpha] = rgba(style.color)
    const opacity = alpha * opacityOf(el, page)
    if (opacity <= 0.01) continue
    const sizePx = parseFloat(style.fontSize)
    const spacingPx = parseFloat(style.letterSpacing) || 0
    const tabular = style.fontVariantNumeric.includes('tabular-nums')
    const baseline = baselineOf(el, style, font)
    const base = { font, size: sizePx * ptPerPx, charSpace: spacingPx * sx, rgb: [r, g, b] as [number, number, number], opacity }
    const add = (text: string, rect: DOMRect, cell = false) => {
      if (!rect.width || rect.right > cut + 0.05 || rect.right < box.left || rect.left > box.right || rect.bottom < box.top || rect.top > box.bottom) return
      ops.push({ ...base, text, x: (rect.left - box.left) * sx, y: (rect.top - box.top + baseline) * sy, width: rect.width * sx, cell })
    }
    for (const node of owners.get(el) ?? []) {
      for (const word of node.data.matchAll(/\S+/g)) {
        const start = word.index ?? 0
        const end = start + word[0].length
        range.setStart(node, start)
        range.setEnd(node, end)
        const rects = range.getClientRects()
        // Tabular figures and words split over lines are placed a character at a time.
        if (rects.length === 1 && rects[0].right <= cut + 0.05 && !(tabular && /\d/.test(word[0]))) {
          add(transform(word[0], style.textTransform), rects[0])
        } else {
          for (let i = start; i < end; i++) {
            range.setStart(node, i)
            range.setEnd(node, i + 1)
            add(transform(node.data[i], style.textTransform), range.getBoundingClientRect(), tabular)
          }
        }
      }
    }
    if (el instanceof HTMLElement) drawn.push(el)
  }

  const saved = new Map<HTMLElement, [string, string]>()
  const set = (el: HTMLElement, value: string) => {
    if (!saved.has(el)) saved.set(el, [el.style.getPropertyValue('-webkit-text-fill-color'), el.style.getPropertyPriority('-webkit-text-fill-color')])
    el.style.setProperty('-webkit-text-fill-color', value, 'important')
  }

  return {
    kept: [...keep],
    hide() {
      for (const el of drawn) set(el, 'transparent')
      // Text that stays in the picture must not inherit the transparency.
      for (const el of keep) if (el instanceof HTMLElement) set(el, 'currentcolor')
    },
    restore() {
      for (const [el, [value, priority]] of saved) {
        if (value) el.style.setProperty('-webkit-text-fill-color', value, priority)
        else el.style.removeProperty('-webkit-text-fill-color')
      }
      saved.clear()
    },
    draw(pdf) {
      const added = new Set(pdf.getFontList ? Object.keys(pdf.getFontList()) : [])
      for (const [font, data] of fonts) {
        if (added.has(font)) continue
        pdf.addFileToVFS(`${font}.ttf`, data)
        pdf.addFont(`${font}.ttf`, font, 'normal')
      }
      let opacity = 1
      for (const op of ops) {
        pdf.setFont(op.font, 'normal')
        pdf.setFontSize(op.size)
        pdf.setTextColor(...op.rgb)
        if (op.opacity !== opacity) {
          opacity = op.opacity
          pdf.setGState(new (pdf as unknown as { GState: new (o: object) => unknown }).GState({ opacity }) as never)
        }
        const natural = pdf.getTextWidth(op.text) + op.charSpace * op.text.length
        if (op.cell) {
          // A tabular figure sits in the middle of its fixed-width cell.
          pdf.text(op.text, op.x + (op.width - natural) / 2, op.y, { baseline: 'alphabetic', charSpace: op.charSpace || undefined })
          continue
        }
        const scale = natural > 0 ? op.width / natural : 1
        pdf.text(op.text, op.x, op.y, {
          baseline: 'alphabetic',
          charSpace: op.charSpace || undefined,
          // Matches the browser's kerning and spacing, so right-aligned figures end where they should.
          horizontalScale: scale > 0.85 && scale < 1.15 ? scale : undefined,
        })
      }
      if (opacity !== 1) pdf.setGState(new (pdf as unknown as { GState: new (o: object) => unknown }).GState({ opacity: 1 }) as never)
    },
  }
}
