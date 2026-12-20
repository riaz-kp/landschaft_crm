/**
 * The photos on a document's pages, ready to go into the PDF as files of their
 * own, like the browser's print does, instead of as part of a picture of the
 * page. A JPEG goes in untouched, with all the detail it has.
 */
export type Photo = {
  /** The same photo used twice is stored in the PDF once. */
  key: string
  data: Uint8Array
  format: 'JPEG' | 'PNG'
  width: number
  height: number
}

export type PhotoCache = Map<string, Promise<Photo | null>>

/**
 * A JPEG's size, if a PDF shows its bytes as the browser does: a PDF ignores
 * the camera's rotation and colour profile, and treats CMYK differently.
 */
function plainJpeg(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))
  let at = 2
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]
    if (marker === 0xff) { at += 1; continue }
    const length = view.getUint16(at + 2)
    const body = at + 4
    if (marker === 0xe1 && text(body, 4) === 'Exif' && rotated(view, body + 6)) return null
    if (marker === 0xe2 && text(body, 11) === 'ICC_PROFILE') return null
    // The frame header: every SOF marker, leaving out the three that are not one.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const components = bytes[body + 5]
      if (components !== 1 && components !== 3) return null
      return { height: view.getUint16(body + 1), width: view.getUint16(body + 3) }
    }
    if (marker === 0xda) return null
    at += 2 + length
  }
  return null
}

/** Whether the photo's EXIF block says it is stored turned or mirrored. */
function rotated(view: DataView, tiff: number): boolean {
  try {
    const little = view.getUint16(tiff) === 0x4949
    const directory = tiff + view.getUint32(tiff + 4, little)
    const entries = view.getUint16(directory, little)
    for (let i = 0; i < entries; i++) {
      const entry = directory + 2 + i * 12
      if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) !== 1
    }
    return false
  } catch {
    return true
  }
}

async function bytesOf(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality))
  if (!blob) throw new Error('The photo could not be converted.')
  return new Uint8Array(await blob.arrayBuffer())
}

/** Any other picture, drawn as the browser shows it: PNG when see-through or a drawing, otherwise JPEG. */
async function redrawn(blob: Blob, shown: { width: number; height: number }): Promise<Omit<Photo, 'key'>> {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const drawing = blob.type.includes('svg')
    // A drawing has no pixels of its own: it is drawn at four times the size it is shown.
    const scale = drawing ? 4 * Math.max(shown.width / img.naturalWidth, shown.height / img.naturalHeight) : 1
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('The photo could not be converted.')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const { width, height } = canvas
    const opaque = !drawing && ctx.getImageData(0, 0, width, height).data.every((v, i) => i % 4 !== 3 || v === 255)
    return opaque
      ? { data: await bytesOf(canvas, 'image/jpeg', 0.95), format: 'JPEG', width, height }
      : { data: await bytesOf(canvas, 'image/png'), format: 'PNG', width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function load(src: string, shown: { width: number; height: number }): Promise<Photo | null> {
  try {
    const response = await fetch(src)
    if (!response.ok) return null
    const blob = await response.blob()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const size = plainJpeg(bytes)
    if (size) return { key: src, data: bytes, format: 'JPEG', ...size }
    return { key: src, ...await redrawn(blob, shown) }
  } catch {
    // Left in the picture of the page instead.
    return null
  }
}

/** The page's loaded photos. One that cannot be read is left out, and stays in the picture of the page. */
export async function photosOf(page: HTMLElement, cache: PhotoCache): Promise<Map<Element, Photo>> {
  const photos = new Map<Element, Photo>()
  await Promise.all([...page.querySelectorAll('img')].map(async (img) => {
    const src = img.currentSrc || img.src
    if (!src || !img.complete || !img.naturalWidth) return
    const { width, height } = img.getBoundingClientRect()
    if (!width || !height) return
    let photo = cache.get(src)
    if (!photo) cache.set(src, photo = load(src, { width, height }))
    const loaded = await photo
    if (loaded) photos.set(img, loaded)
  }))
  return photos
}
