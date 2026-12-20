import { PAGE_H, PAGE_W, imagesLoaded } from './printKit'
import { photosOf, type PhotoCache } from './pdfImages'
import { textLayer } from './pdfText'
import { vectorLayer } from './pdfVector'

/**
 * The document's A4 pages, as laid out on screen, made into a PDF file in the
 * browser, as vector as the browser's own print: boxes, borders and drawings
 * become paths (pdfVector.ts) and text real text (pdfText.ts), so they stay
 * sharp at any zoom and the text can be selected. Photos go in as their own
 * files (pdfImages.ts). What cannot be redrawn stays in a picture of the page,
 * taken by the browser itself and placed under the rest. The libraries load only when a PDF is made.
 */
export async function pagesToPdf(sheet: HTMLElement, fileName: string, onPage?: (done: number, total: number) => void): Promise<File> {
  const [{ domToJpeg }, { jsPDF }] = await Promise.all([import('modern-screenshot'), import('jspdf')])
  await imagesLoaded(sheet)
  const pages = [...sheet.querySelectorAll<HTMLElement>('.quote-page')]
  if (!pages.length) throw new Error('The pages are not ready yet.')

  // On a phone the sheet is zoomed out to fit the screen, and text drawn at that zoom
  // wraps where the printed page does not. The pictures are taken at full size, with the
  // sheet held out of the page's flow meanwhile so the dialog over it stays where it is.
  sheet.classList.add('quote-capturing')
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  try {
    return await drawPages(pages, fileName, jsPDF, domToJpeg, onPage)
  } finally {
    sheet.classList.remove('quote-capturing')
  }
}

async function drawPages(
  pages: HTMLElement[], fileName: string,
  jsPDF: typeof import('jspdf').jsPDF, domToJpeg: typeof import('modern-screenshot').domToJpeg,
  onPage?: (done: number, total: number) => void,
): Promise<File> {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const photos: PhotoCache = new Map()
  for (const [i, page] of pages.entries()) {
    onPage?.(i, pages.length)
    const text = await textLayer(page, PAGE_W, PAGE_H, 210, 297)
    const shapes = vectorLayer(page, PAGE_W, PAGE_H, 210, 297, text.kept, await photosOf(page, photos))
    // The picture is taken without the text and shapes drawn over it; a page with
    // nothing else on it needs no picture at all.
    let jpeg: string | null = null
    if (shapes.needsPicture) {
      text.hide()
      shapes.hide()
      try {
        jpeg = await domToJpeg(page, {
          width: PAGE_W,
          height: PAGE_H,
          // Three times the screen size, close to 300 dots an inch: sharp when printed.
          scale: 3,
          quality: 0.92,
          backgroundColor: '#ffffff',
          // The page's on-screen shadow and gap are not part of the paper.
          style: { margin: '0', boxShadow: 'none' },
        })
      } finally {
        shapes.restore()
        text.restore()
      }
    }
    if (i > 0) pdf.addPage()
    if (jpeg) pdf.addImage(jpeg, 'JPEG', 0, 0, 210, 297, undefined, 'FAST')
    await shapes.draw(pdf)
    text.draw(pdf)
  }
  onPage?.(pages.length, pages.length)
  return new File([pdf.output('blob')], fileName, { type: 'application/pdf' })
}

/** "QT-LND26101-01 - ABC Holdings - Residence Garden.pdf", without characters file systems refuse. */
export function pdfFileName(parts: (string | undefined)[]): string {
  const name = parts.filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return `${name || 'Document'}.pdf`
}

/** Saves the file to this device. */
export function downloadFile(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
