import { hasPermission } from './roles'
import type { Employee, PermissionMatrix, Project } from './types'

/**
 * How much of a project's money someone may see.
 *  all     its value, payments and everything on its Accounts tab
 *  design  only the design side: the design value and the design slabs
 *  none    nothing
 */
export type MoneyLevel = 'all' | 'design' | 'none'

/**
 * Accounts access shows the money of every project. A person given "design
 * project accounts" sees it on design projects: all of it when design is all
 * the project carries, and the design side alone when it has execution or AMC
 * too, whose figures stay with Accounts and Execution.
 */
export function moneyLevel(
  permissions: PermissionMatrix | undefined, person: Pick<Employee, 'role' | 'designAccounts'>, project: Pick<Project, 'services'>,
): MoneyLevel {
  if (hasPermission(permissions, person.role, 'Accounts', 'view')) return 'all'
  if (!person.designAccounts || !project.services.design) return 'none'
  return project.services.execution || project.services.amc ? 'design' : 'all'
}

/** The contract value to show at that level; undefined when it is not theirs to see, or not set yet. */
export function contractValue(project: Pick<Project, 'value' | 'designValue'>, level: MoneyLevel): number | undefined {
  if (level === 'all') return project.value
  return level === 'design' ? project.designValue || undefined : undefined
}
