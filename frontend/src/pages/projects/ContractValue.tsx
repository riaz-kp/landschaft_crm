import { contractValue } from '../../domain/money'
import { formatCurrency } from '../../domain/format'
import type { Project } from '../../domain/types'
import { useMoney } from '../../state/money'

/** A project's value in a list: as much of it as the person may see, or a dash. */
export function ContractValue({ project }: { project: Project }) {
  const level = useMoney().levelFor(project)
  const value = contractValue(project, level)
  if (value === undefined) {
    return <span className="text-stone-400">{level === 'design' ? 'Not set' : '—'}</span>
  }
  return (
    <>
      {formatCurrency(value, true)}
      {level === 'design' && <span className="block text-xs text-stone-400">design</span>}
    </>
  )
}
