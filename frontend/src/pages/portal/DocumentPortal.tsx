import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import type { Client, Project } from '../../domain/types'
import { PrintView } from '../quotations/QuotePrint'
import { ScopePrintView } from '../quotations/ScopePrint'
import { PortalFrame, PortalLoading, PortalMessage } from './Portal'
import { loadCommercialDoc, type CommercialDocData } from './portalData'

/**
 * A BOQ, quotation or scope proposal sent to the client on WhatsApp: the same
 * A4 pages the team prints, to read on the phone or save as a PDF.
 */
export function DocumentPortal() {
  const { token = '' } = useParams()
  const [data, setData] = useState<CommercialDocData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    loadCommercialDoc(token).then(
      (loaded) => live && setData(loaded),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [token])

  if (error) return <PortalFrame><PortalMessage title="This document can't be opened" message={error} /></PortalFrame>
  if (!data) return <PortalFrame><PortalLoading /></PortalFrame>

  // The pages need only these of the project and client.
  const project = data.project as Project
  const client = { id: project.clientId, name: data.clientName } as Client
  const View = data.quote.kind === 'Scope' ? ScopePrintView : PrintView
  return <View quote={data.quote} project={project} client={client} settings={data.documents} forClient />
}
