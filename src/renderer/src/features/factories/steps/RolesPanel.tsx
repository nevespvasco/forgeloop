import type { Role, Step } from '@shared/domain'
import { MAX_ROLES, roleIdFor } from '@shared/roles-helpers'
import { Button, IconButton } from '@/components/Button'
import { Field, Select, TextArea, TextInput } from '@/components/Fields'
import { pluralize } from '@/lib/format'
import { withoutKey } from '@/lib/steps'
import { useLevels } from '@/lib/useLevels'
import { toast } from '@/state/toasts'
import { useUndoableList } from './useUndoableList'

/** Clears `roleId` on every step that took the removed role. */
function dropRole(steps: readonly Step[], id: string): Step[] {
  return steps.map((s) => {
    const own = s.roleId === id ? withoutKey(s, 'roleId') : s
    return own.steps ? { ...own, steps: dropRole(own.steps, id) } : own
  })
}

function roleWithoutTier(role: Role): Role {
  const { tier: _tier, ...rest } = role
  return rest
}

function usesOf(steps: readonly Step[], id: string): number {
  return steps.reduce((n, s) => n + (s.roleId === id ? 1 : 0) + (s.steps ? usesOf(s.steps, id) : 0), 0)
}

/**
 * The factory's named roles (ADR-0146): instructions and a level set once and taken by any model step. A step's own settings win,
 * and its own instructions are added after the role's.
 */
export function RolesPanel({ roles, steps, onChange }: { roles: readonly Role[]; steps: readonly Step[]; onChange(roles: Role[], steps?: Step[]): void }) {
  const levels = useLevels()
  const latest = useUndoableList({ roles, steps, onChange })
  const set = (i: number, next: Role): void => onChange(roles.map((r, j) => (j === i ? next : r)))
  const add = (): void => {
    const title = 'Reviewer'
    onChange([...roles, { id: roleIdFor(title, roles.map((r) => r.id)), title, system: '' }])
  }
  const remove = (i: number): void => {
    const role = roles[i]
    if (!role) return
    const before = { roles, steps }
    const after = { roles: roles.filter((_, j) => j !== i), steps: dropRole(steps, role.id) }
    onChange(after.roles, after.steps)
    toast.undoable('Role removed', role.title, () => {
      const now = latest.current
      if (JSON.stringify([now.roles, now.steps]) === JSON.stringify([after.roles, after.steps])) now.onChange([...before.roles], [...before.steps])
      else toast.info('Not undone', 'The factory changed since, so it was left as it is.')
    })
  }
  return (
    <>
      <p className="field__hint">Instructions you write once and give to several steps. Pick a role in a step, under “Model and skills”.</p>
      {roles.length > 0 ? (
        <ul className="roles__list" aria-label="Shared roles">
          {roles.map((role, i) => {
            const uses = usesOf(steps, role.id)
            return (
              <li key={role.id} className="roles__item">
                <div className="roles__row">
                  <Field label="Name">
                    {(id) => <TextInput id={id} value={role.title} maxLength={60} onChange={(e) => set(i, { ...role, title: e.target.value })} />}
                  </Field>
                  <Field label="Level">
                    {(id) => (
                      <Select id={id} value={role.tier ?? ''} onChange={(e) => set(i, e.target.value ? { ...role, tier: e.target.value } : roleWithoutTier(role))}>
                        <option value="">Leave it to the step</option>
                        {levels.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                      </Select>
                    )}
                  </Field>
                  <IconButton size="sm" icon="trash" label={`Remove the role ${role.title}`} onClick={() => remove(i)} />
                </div>
                <Field label="Instructions" hint={uses > 0 ? `Used by ${pluralize(uses, 'step')}, before the step’s own instructions.` : 'No step uses it yet.'}>
                  {(id) => <TextArea id={id} rows={3} value={role.system ?? ''} onChange={(e) => set(i, { ...role, system: e.target.value })} />}
                </Field>
              </li>
            )
          })}
        </ul>
      ) : null}
      <div><Button size="sm" icon="plus" disabled={roles.length >= MAX_ROLES} onClick={add}>Add a role</Button></div>
    </>
  )
}
