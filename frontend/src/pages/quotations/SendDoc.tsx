import { useEffect, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useSession } from '../../state/session'
import { Icon } from '../../components/Icon'
import { Checkbox, Modal } from '../../components/ui'
import { whatsappUrl } from '../../domain/format'
import { KIND_TITLE } from '../../domain/quotation'
import type { Client, CommercialDoc, Project, Quotation } from '../../domain/types'
import { pdfPath, useQuoteAccess } from './access'
import { downloadFile, pagesToPdf, pdfFileName } from './pdfFile'

/** The document's name in the WhatsApp message. */
const IN_MESSAGE: Record<CommercialDoc, string> = { BOQ: 'Bill of Quantities', Quotation: 'quotation', Scope: 'Scope of Services & Fee Proposal' }

/** Opens the document's A4 pages with the WhatsApp dialog, which is where the PDF is made. */
export function SendDocLink({ quote }: { quote: Pick<Quotation, 'id'> }) {
  return (
    <Link to={`${pdfPath(quote)}?send=whatsapp`} className="btn-secondary" title="Send the PDF to the client on WhatsApp">
      <Icon name="chat" className="h-4 w-4" /> Send on WhatsApp
    </Link>
  )
}

const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

/**
 * Sends the document to the client on WhatsApp as a PDF file. The PDF is made
 * from the pages on screen; on a phone the share menu attaches it to the
 * WhatsApp chat the sender picks. Where the browser cannot share files (most
 * computers), the PDF downloads and the client's chat opens to attach it to.
 * Sending a draft can mark it Sent, which ticks the project's checklist.
 */
export function SendDocDialog({ quote, project, client, sheet, ready, onClose }: {
  quote: Quotation
  project: Project
  client?: Client
  /** The element holding the laid-out A4 pages. */
  sheet: RefObject<HTMLDivElement | null>
  /** False while the pages are still being laid out. */
  ready: boolean
  onClose: () => void
}) {
  const { user } = useSession()
  const { canEdit } = useQuoteAccess()
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [markSent, setMarkSent] = useState(true)
  const [sent, setSent] = useState(false)
  const [marked, setMarked] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const phone = client?.whatsapp || client?.phone || ''
  const canMark = quote.status === 'Draft' && canEdit(quote.kind)
  const message = [
    `Hello${client ? ` ${client.name}` : ''},`,
    `Please find attached the ${IN_MESSAGE[quote.kind]} ${quote.number} for ${project.name} from Landschaft.`,
  ].join('\n')

  // Make the PDF as soon as the pages are laid out.
  useEffect(() => {
    if (!ready) return
    let live = true
    const name = pdfFileName([quote.number, client?.name, project.name])
    pagesToPdf(sheet.current!, name, (done, total) => live && setProgress([done, total])).then(
      (made) => live && setFile(made),
      (e: unknown) => live && setError(e instanceof Error ? e.message : 'The PDF could not be made.'),
    )
    return () => {
      live = false
    }
  }, [ready, attempt])

  // Browsers share files only from a secure (https) page: opened over plain http, the phone cannot attach the PDF.
  const insecure = !window.isSecureContext
  const canShareFile = Boolean(file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] }))

  const afterSend = () => {
    setSent(true)
    if (!canMark || !markSent) return
    api.quotations.update(quote.id, { status: 'Sent' }, user.id)
    setMarked(true)
  }

  const share = async () => {
    if (!file) return
    try {
      await navigator.share({ files: [file], title: `${quote.number} · ${KIND_TITLE[quote.kind]}`, text: message })
      afterSend()
    } catch (e) {
      // Closing the share menu is not an error.
      if (e instanceof DOMException && e.name === 'AbortError') return
      setError('This browser would not share the file. Download it and attach it in WhatsApp instead.')
    }
  }

  const downloadAndOpenChat = () => {
    if (!file) return
    downloadFile(file)
    window.open(whatsappUrl(phone, message), '_blank', 'noopener')
    setDownloaded(true)
    afterSend()
  }

  const making = !file && !error
  return (
    <Modal title={`Send ${quote.number} on WhatsApp`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-stone-600">
          The {KIND_TITLE[quote.kind]} goes as a PDF of these pages{client ? <> to <strong>{client.name}</strong></> : null}
          {phone ? <> on <strong className="whitespace-nowrap">{phone}</strong></> : <> — there is no WhatsApp number on the client, so pick the chat in WhatsApp</>}.
        </p>

        <div className="flex items-center gap-3 rounded-xl border border-stone-200 bg-stone-50/70 px-3.5 py-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600">
            <Icon name="doc" className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            {file ? (
              <>
                <p className="truncate text-sm font-medium text-stone-900">{file.name}</p>
                <p className="text-xs text-stone-500">PDF · {kb(file.size)}</p>
              </>
            ) : error ? (
              <p className="text-sm font-medium text-red-700">{error}</p>
            ) : (
              <>
                <p className="text-sm font-medium text-stone-900">Making the PDF…</p>
                <p className="text-xs text-stone-500">
                  {!ready ? 'Laying out the pages' : progress ? `Page ${Math.min(progress[0] + 1, progress[1])} of ${progress[1]}` : 'Loading images'}
                </p>
              </>
            )}
          </div>
          {making && <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />}
        </div>

        {canMark && !sent && (
          <Checkbox checked={markSent} onChange={setMarkSent} label="Mark the document as Sent" />
        )}

        {sent ? (
          <p className="flex items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-2.5 text-sm font-medium text-brand-800">
            <Icon name="check" className="h-4 w-4" />
            {downloaded ? 'PDF downloaded and WhatsApp opened — attach the PDF in the chat.' : 'Shared.'}
            {marked && ' Marked as Sent.'}
          </p>
        ) : (
          <p className="text-xs text-stone-500">
            {canShareFile
              ? <>
                  Tap <strong>Share PDF</strong>, choose WhatsApp, then {client ? <>{client.name}&apos;s</> : 'the client’s'} chat. The message goes with it.
                  {' '}No WhatsApp in the list (a computer without the WhatsApp app)? Use <strong>Download &amp; open WhatsApp</strong> and attach the PDF in the chat.
                </>
              : insecure
                ? <>This page is open on a plain <strong>http://</strong> address, where browsers do not let a page attach files. Open the CRM on its https address to share the PDF straight into WhatsApp — or download it here and attach it in the chat that opens.</>
                : <>This device cannot attach files to WhatsApp directly: the PDF downloads and the client&apos;s chat opens with the message, then attach the PDF there (the paperclip, or drag it in).</>}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {canShareFile && (
            <button type="button" onClick={() => void share()} disabled={!file} className="btn-primary">
              <Icon name="chat" className="h-4 w-4" /> Share PDF
            </button>
          )}
          <button type="button" onClick={downloadAndOpenChat} disabled={!file} className={canShareFile ? 'btn-secondary' : 'btn-primary'}>
            <Icon name="chat" className="h-4 w-4" /> {canShareFile ? 'Download & open WhatsApp' : 'Download PDF & open WhatsApp'}
          </button>
          <button type="button" onClick={() => file && downloadFile(file)} disabled={!file} className="btn-secondary">
            Download only
          </button>
          {error && (
            <button type="button" onClick={() => { setError(null); setFile(null); setProgress(null); setAttempt((n) => n + 1) }} className="btn-ghost">
              Try again
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
