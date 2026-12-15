import { ROLES } from './roles'
import type { Employee, ID } from './types'

/**
 * The reporting tree behind Employees → Company Structure, laid out left to right as a
 * mind map: the CEO on the left, each reporting line branching to the right.
 */

/** Card size and spacing on the chart, in CSS pixels at 100% zoom. */
export const NODE_W = 220
export const NODE_H = 76
const COL_GAP = 44
const ROW_GAP = 14
const PAD = 24

export interface OrgNode {
  /** The employee's id, or ROOT_ID for the company card. */
  id: ID
  employee?: Employee
  children: OrgNode[]
  /** Everyone below this person, at any depth. */
  teamSize: number
  depth: number
  x: number
  y: number
  /** Has reports that are folded away. */
  collapsed: boolean
}

/** The company card that heads the chart when more than one person has no manager. */
export const ROOT_ID = '__company__'

const rank = (e: Employee) => Object.keys(ROLES).indexOf(e.role)
const bySeniority = (a: Employee, b: Employee) => rank(a) - rank(b) || a.name.localeCompare(b.name)

/**
 * Who reports to whom, with loops broken. The super admin login is a system
 * account, not a person, so it never appears; someone whose manager is missing
 * (or is the super admin) starts a branch of their own.
 */
export function reportingLines(employees: Employee[]) {
  const people = employees.filter((e) => e.role !== 'super_admin')
  const byId = new Map(people.map((e) => [e.id, e]))
  const managerOf = (e: Employee) => (e.reportsTo && e.reportsTo !== e.id && byId.has(e.reportsTo) ? e.reportsTo : undefined)

  const children = new Map<ID, Employee[]>()
  const roots: Employee[] = []
  for (const e of people) {
    const boss = managerOf(e)
    if (boss) children.set(boss, [...(children.get(boss) ?? []), e])
    else roots.push(e)
  }
  // A loop (A reports to B, B to A) has no top: lift its most senior member out as a root.
  const reached = new Set<ID>()
  const walk = (id: ID) => {
    if (reached.has(id)) return
    reached.add(id)
    for (const c of children.get(id) ?? []) walk(c.id)
  }
  roots.forEach((r) => walk(r.id))
  for (const e of [...people].sort(bySeniority)) {
    if (reached.has(e.id)) continue
    const boss = managerOf(e)!
    children.set(boss, (children.get(boss) ?? []).filter((c) => c.id !== e.id))
    roots.push(e)
    walk(e.id)
  }
  for (const list of children.values()) list.sort(bySeniority)
  roots.sort(bySeniority)
  return { roots, children, byId }
}

/** Everyone under a person, at any depth — the people they cannot be made to report to. */
export function teamOf(employees: Employee[], id: ID): Set<ID> {
  const { children } = reportingLines(employees)
  const out = new Set<ID>()
  const walk = (at: ID) => {
    for (const c of children.get(at) ?? []) {
      if (out.has(c.id)) continue
      out.add(c.id)
      walk(c.id)
    }
  }
  walk(id)
  return out
}

/** The managers above a person, nearest first. */
export function chainOf(employees: Employee[], id: ID): ID[] {
  const { byId } = reportingLines(employees)
  const out: ID[] = []
  for (let at = byId.get(id)?.reportsTo; at && byId.has(at) && !out.includes(at) && at !== id; at = byId.get(at)?.reportsTo) {
    out.push(at)
  }
  return out
}

export interface OrgLayout {
  root: OrgNode
  nodes: OrgNode[]
  width: number
  height: number
  /** People other than the top of the tree who have no manager set. */
  unassigned: Employee[]
}

/**
 * Positions every visible card. Leaves take the next free row; a manager sits
 * level with the middle of their reports. Folded branches count as leaves.
 */
export function layoutOrg(employees: Employee[], collapsed: Set<ID>): OrgLayout {
  const { roots, children } = reportingLines(employees)

  const build = (e: Employee, depth: number): OrgNode => {
    const kids = (children.get(e.id) ?? []).map((c) => build(c, depth + 1))
    return {
      id: e.id, employee: e, children: kids, depth, x: 0, y: 0, collapsed: false,
      teamSize: kids.reduce((n, k) => n + 1 + k.teamSize, 0),
    }
  }
  const company = roots.length !== 1
  const tops = roots.map((r) => build(r, company ? 1 : 0))
  const root: OrgNode = company
    ? { id: ROOT_ID, children: tops, depth: 0, x: 0, y: 0, collapsed: false, teamSize: tops.reduce((n, k) => n + 1 + k.teamSize, 0) }
    : tops[0] ?? { id: ROOT_ID, children: [], depth: 0, x: 0, y: 0, collapsed: false, teamSize: 0 }

  const nodes: OrgNode[] = []
  let row = 0
  let maxDepth = 0
  const place = (n: OrgNode) => {
    n.collapsed = n.children.length > 0 && collapsed.has(n.id)
    n.x = PAD + n.depth * (NODE_W + COL_GAP)
    maxDepth = Math.max(maxDepth, n.depth)
    nodes.push(n)
    if (n.children.length === 0 || n.collapsed) {
      n.y = PAD + row++ * (NODE_H + ROW_GAP)
      return
    }
    n.children.forEach(place)
    n.y = (n.children[0].y + n.children[n.children.length - 1].y) / 2
  }
  place(root)

  // The CEO is expected to have no manager; anyone else without one is worth a nudge.
  const unassigned = roots.filter((r) => r.role !== 'ceo')

  return {
    root,
    nodes,
    width: PAD * 2 + (maxDepth + 1) * NODE_W + maxDepth * COL_GAP,
    height: PAD * 2 + Math.max(row, 1) * (NODE_H + ROW_GAP) - ROW_GAP,
    unassigned,
  }
}

/** Ids of every manager who has reports, for "collapse all". */
export function managerIds(employees: Employee[]): ID[] {
  const { children } = reportingLines(employees)
  return [...children.entries()].filter(([, list]) => list.length > 0).map(([id]) => id)
}
