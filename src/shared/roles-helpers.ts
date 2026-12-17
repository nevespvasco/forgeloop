/**
 * Named roles (ADR-0146): a factory names a role once (its instructions, skills, level, effort, provider and model) and a model step
 * takes it with `roleId`. Zod-free so the renderer can use it.
 *
 * What the step sets itself always wins: a role only fills what the step left unset. The role's instructions come first and the
 * step's own instructions, when it has any, are added after them. Applied once, when a run is created, so the run stores the steps
 * as they ran.
 */

export const MAX_ROLES = 12
export const MAX_ROLE_SYSTEM_CHARS = 20_000
export const ROLE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/

/** What a role carries. Mirrors `RoleSchema` in `domain.ts`. */
export interface RoleLike {
  id: string
  title: string
  system?: string
  skills?: string[]
  tier?: string
  effort?: string
  providerId?: string
  model?: string
}

interface StepLike {
  roleId?: string
  system?: string
  skills?: string[]
  tier?: string
  effort?: string
  providerId?: string
  model?: string
  steps?: StepLike[]
}

/** One step with its role's settings filled in where the step left them unset. A step without a known role is returned as is. */
export function withRole<S extends StepLike>(step: S, roles: readonly RoleLike[] | undefined): S {
  const role = step.roleId ? roles?.find((r) => r.id === step.roleId) : undefined
  const children = step.steps ? { steps: step.steps.map((child) => withRole(child, roles)) } : {}
  if (!role) return { ...step, ...children }
  const own = (step.system ?? '').trim()
  const theirs = (role.system ?? '').trim()
  const system = theirs && own ? `${theirs}\n\n${own}` : theirs || step.system
  // A model chosen on the step belongs to the step's provider; only take the role's pair when the step chose neither.
  const ownModel = step.providerId !== undefined || step.model !== undefined
  return {
    ...step,
    ...children,
    ...(system !== undefined ? { system } : {}),
    ...(step.skills === undefined && role.skills !== undefined ? { skills: [...role.skills] } : {}),
    ...(step.tier === undefined && role.tier !== undefined ? { tier: role.tier } : {}),
    ...(step.effort === undefined && role.effort !== undefined ? { effort: role.effort } : {}),
    ...(!ownModel && role.providerId !== undefined ? { providerId: role.providerId } : {}),
    ...(!ownModel && role.model !== undefined ? { model: role.model } : {})
  }
}

/** A factory's steps with their roles applied (see `withRole`). */
export function applyRoles<F extends { roles?: RoleLike[]; steps: StepLike[] }>(factory: F): F {
  if (!factory.roles?.length) return factory
  return { ...factory, steps: factory.steps.map((step) => withRole(step, factory.roles)) }
}

/** What is wrong with a step's role, in words, or undefined. */
export function roleProblem(roleId: string | undefined, roles: readonly RoleLike[] | undefined): string | undefined {
  if (roleId === undefined) return undefined
  return roles?.some((r) => r.id === roleId) ? undefined : `The role "${roleId}" is not one of this workflow's roles.`
}

/** A new role's id, made from its title and unique among `taken`. */
export function roleIdFor(title: string, taken: readonly string[]): string {
  const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'role'
  let id = base
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
  return id
}
