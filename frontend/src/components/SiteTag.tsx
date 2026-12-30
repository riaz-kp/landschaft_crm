import type { ForemanSite } from '../domain/sites'
import { Badge } from './ui'

/** "Live" or "Finished", with what else a foreman should know: work on hold, or there for the AMC. */
export function SiteTag({ site }: { site: ForemanSite }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {site.state === 'Live' ? (
        <Badge tone="green"><span className="h-1.5 w-1.5 rounded-full bg-brand-500" /> Live</Badge>
      ) : <Badge tone="stone">Finished</Badge>}
      {site.project.status === 'On Hold' && <Badge tone="amber">On hold</Badge>}
      {site.amc && <Badge tone="clay">AMC</Badge>}
    </span>
  )
}
