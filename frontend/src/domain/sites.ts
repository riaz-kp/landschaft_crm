import type { Project, SiteAssignment } from './types'

/** Whether site work is going on, or over. */
export type SiteState = 'Live' | 'Finished'

/**
 * A foreman's site is finished once its project is marked Completed, unless
 * they are on its AMC team: maintenance goes on after handover, and they still
 * file reports there.
 */
export function siteState(project: Pick<Project, 'status'>, assignment?: Pick<SiteAssignment, 'amc'>): SiteState {
  return project.status === 'Completed' && !assignment?.amc ? 'Finished' : 'Live'
}

export interface ForemanSite {
  project: Project
  amc: boolean
  state: SiteState
  /** The days they are planned there, earliest first. */
  days: string[]
}

/** A foreman's sites, live ones first. */
export function foremanSites(assignments: SiteAssignment[], projects: Project[], foremanId: string): ForemanSite[] {
  const sites = assignments.filter((a) => a.foremanId === foremanId).flatMap((a) => {
    const project = projects.find((p) => p.id === a.projectId)
    return project ? [{ project, amc: Boolean(a.amc), state: siteState(project, a), days: a.days ?? [] }] : []
  })
  return sites.sort((a, b) => (a.state === b.state ? a.project.name.localeCompare(b.project.name) : a.state === 'Live' ? -1 : 1))
}
