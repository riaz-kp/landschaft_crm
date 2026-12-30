import { moneyLevel } from '../domain/money'
import { hasPermission } from '../domain/roles'
import type { Project } from '../domain/types'
import { useDb } from './useDb'
import { useSession } from './session'

/** What the signed-in person may see of projects' money. See domain/money. */
export function useMoney() {
  const { settings } = useDb()
  const { user } = useSession()
  const everything = hasPermission(settings.permissions, user.role, 'Accounts', 'view')
  return {
    /** Accounts access: every project's figures. */
    everything,
    /** Sees figures on some projects at least, so a list has a value column. */
    some: everything || Boolean(user.designAccounts),
    levelFor: (project: Pick<Project, 'services'>) => moneyLevel(settings.permissions, user, project),
  }
}
