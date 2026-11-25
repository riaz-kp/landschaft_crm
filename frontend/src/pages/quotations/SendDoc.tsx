import { useState } from 'react'
import { api } from '../../api/client'
import { useDb } from '../../state/useDb'
import { useSession } from '../../state/session'
import { usePermissions } from '../../state/permissions'
import { Icon } from '../../components/Icon'
import { Checkbox } from '../../components/ui'
import { ShareLinkModal, newShareToken, portalUrl } from '../../components/ShareLink'
import { KIND_TITLE } from '../../domain/quotation'
import type { CommercialDoc, Quotation } from '../../domain/types'
import { useQuoteAccess } from './access'

/** The document's name in the WhatsApp message. */
const IN_MESSAGE: Record<CommercialDoc, string> = { BOQ: 'Bill of Quantities', Quotation: 'quotation', Scope: 'Scope of Services & Fee Proposal' }

/**
 * Sends a BOQ, quotation or scope proposal to the client on WhatsApp, as a
 * link to its A4 pages (/portal/doc/…) that opens without a login and can be
 * saved as a PDF. The link is made the first time and stays until it is
 * turned off; sending a draft can mark it Sent, which ticks the project's checklist.
 */
export function SendDocButton({ quote, compact }: { quote: Quotation; compact?: boolean }) {
  const db = useDb()
  const { user } = useSession()
  const { canView } = usePermissions()
  const { canEdit } = useQuoteAccess()
  const [open, setOpen] = useState(false)
  const [markSent, setMarkSent] = useState(true)
  const canManage = canEdit(quote.kind)
  if (!canManage && !(quote.shareToken && canView('Projects'))) return null

  const project = db.projects.find((p) => p.id === quote.projectId)
  const client = db.clients.find((c) => c.id === (project?.clientId ?? quote.clientId))
  const draft = quote.status === 'Draft'
  const message = [
    `Hello${client ? ` ${client.name}` : ''},`,
    `Please find the ${IN_MESSAGE[quote.kind]} ${quote.number}${project ? ` for ${project.name}` : ''} from Landschaft.`,
    'Open the link to read it, or to save it as a PDF:',
  ].join('\n')

  return (
    <>
      <button
        type="button" onClick={() => setOpen(true)}
        className={`btn-secondary shrink-0 ${compact ? 'py-1.5' : ''}`}
        title="Send to the client on WhatsApp" aria-label="Send on WhatsApp"
      >
        <Icon name="chat" className="h-4 w-4" />
        {compact ? <span className="hidden sm:inline">WhatsApp</span> : 'Send on WhatsApp'}
      </button>
      {open && (
        <ShareLinkModal
          title={`Send ${quote.number} on WhatsApp`}
          intro={<>
            The client opens this link — no login — to read the {KIND_TITLE[quote.kind]} as its A4 pages, and can save it as a PDF.
            It always shows the document as it is now, so later changes reach them too, until the link is turned off.
          </>}
          url={quote.shareToken && portalUrl('doc', quote.shareToken)}
          phone={client?.whatsapp || client?.phone || undefined}
          message={message}
          canManage={canManage}
          onCreate={() => api.quotations.update(quote.id, { shareToken: newShareToken() })}
          onDisable={() => api.quotations.update(quote.id, { shareToken: undefined })}
          onSend={() => {
            if (draft && markSent && canManage) api.quotations.update(quote.id, { status: 'Sent' }, user.id)
          }}
          onClose={() => setOpen(false)}
        >
          {draft && canManage && (
            <Checkbox checked={markSent} onChange={setMarkSent} label="Mark the document as Sent when the WhatsApp message opens" />
          )}
        </ShareLinkModal>
      )}
    </>
  )
}
