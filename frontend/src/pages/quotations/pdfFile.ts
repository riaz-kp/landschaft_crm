import { PAGE_H, PAGE_W, imagesLoaded } from './printKit'

/**
 * The document's A4 pages, as laid out on screen, made into a PDF file in the
 * browser: each page is drawn as a picture by the browser itself (so it looks
 * exactly as printed) and placed on an A4 page. Text in it cannot be selected.
 * The libraries load only when a PDF is made.
 */
export async function pagesToPdf(sheet: HTMLElement, fileName: string, onPage?: (done: number, total: number) => void): Promise<File> {
  const [{ domToJpeg }, { jsPDF }] = await Promise.all([import('modern-screenshot'), import('jspdf')])
  await imagesLoaded(sheet)
  const pages = [...sheet.querySelectorAll<HTMLElement>('.quote-page')]
  if (!pages.length) throw new Error('The pages are not ready yet.')

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  for (const [i, page] of pages.entries()) {
    onPage?.(i, pages.length)
    const jpeg = await domToJpeg(page, {
      width: PAGE_W,
      height: PAGE_H,
      // Twice the screen size: sharp on a phone and when printed, a few hundred KB a page.
      scale: 2,
      quality: 0.85,
      backgroundColor: '#ffffff',
      // The page's on-screen shadow and gap are not part of the paper.
      style: { margin: '0', boxShadow: 'none' },
    })
    if (i > 0) pdf.addPage()
    pdf.addImage(jpeg, 'JPEG', 0, 0, 210, 297, undefined, 'FAST')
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
