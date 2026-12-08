import type { Client, Lead, Project } from './types'

/**
 * Who a project's documents are addressed to: its client, or — for an enquiry
 * opened from a lead that is not won yet, so has no client record — the lead,
 * read as a client (name, numbers, email, and its location as the address).
 */
export function partyOf(db: { clients: Client[]; leads: Lead[] }, project?: Pick<Project, 'clientId' | 'leadId'>): Client | undefined {
  if (!project) return undefined
  const client = project.clientId ? db.clients.find((c) => c.id === project.clientId) : undefined
  if (client) return client
  const lead = project.leadId ? db.leads.find((l) => l.id === project.leadId) : undefined
  if (!lead) return undefined
  return {
    id: '',
    name: lead.name,
    phone: lead.phone,
    whatsapp: lead.whatsapp || lead.phone,
    email: lead.email,
    address: lead.location,
    leadId: lead.id,
    createdAt: lead.createdAt,
  }
}
