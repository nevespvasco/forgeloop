import { useId, useState } from 'react'
import type { Role, Step } from '@shared/domain'
import { MAX_ROLES, roleIdFor } from '@shared/roles-helpers'
import { Button, IconButton } from '@/components/Button'
import { Field, Select, TextArea, TextInput } from '@/components/Fields'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { useLevels } from '@/lib/useLevels'
import { pluralize } from '@/lib/format'
import { withoutKey } from '@/lib/steps'

/** Clears `roleId` on every step that took the removed role. */
function dropRole(steps: Step[], id: string): Step[] {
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
  const [open, setOpen] = useState(roles.length > 0)
  const panelId = useId()
  const set = (i: number, next: Role): void => onChange(roles.map((r, j) => (j === i ? next : r)))
  const add = (): void => {
    const title = 'Reviewer'
    onChange([...roles, { id: roleIdFor(title, roles.map((r) => r.id)), title, system: '' }])
    setOpen(true)
  }
  const remove = (i: number): void => {
    const role = roles[i]
    if (!role) return
    onChange(roles.filter((_, j) => j !== i), dropRole([...steps], role.id))
  }
  return (
    <section className="roles" aria-label="Roles">
      <div className="roles__head">
        <button type="button" className="link-button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)}>
          Roles{roles.length > 0 ? ` (${roles.length})` : ''}
        </button>
        <span className="faint">Instructions and a level you set once and give to several steps.</span>
        <span className="spacer" />
        <Button size="sm" icon="plus" disabled={roles.length >= MAX_ROLES} onClick={add}>
          Add a role
        </Button>
      </div>
      {open ? (
        <ul id={panelId} className="roles__list">
          {roles.length === 0 ? <li className="faint">No roles yet. A role such as “Reviewer” keeps the same instructions on every step that takes it.</li> : null}
          {roles.map((role, i) => (
            <li key={role.id} className="roles__item">
              <div className="sentence">
                <Field label="Name">
                  {(id) => <TextInput id={id} value={role.title} maxLength={60} onChange={(e) => set(i, { ...role, title: e.target.value })} />}
                </Field>
                <Field label="Level">
                  {(id) => (
                    <Select id={id} value={role.tier ?? ''} onChange={(e) => set(i, e.target.value ? { ...role, tier: e.target.value } : roleWithoutTier(role))}>
                      <option value="">Leave it to the step</option>
                      {levels.map((l) => <option key={l.id} value={l.id}>{tierOptionLabel(l.id, levels)}</option>)}
                    </Select>
                  )}
                </Field>
                <span className="faint">{pluralize(usesOf(steps, role.id), 'step')}</span>
                <IconButton size="sm" icon="trash" label={`Remove the role ${role.title}`} onClick={() => remove(i)} />
              </div>
              <Field label="Instructions" hint="Added before the step’s own instructions on every step with this role.">
                {(id) => <TextArea id={id} rows={3} value={role.system ?? ''} onChange={(e) => set(i, { ...role, system: e.target.value })} />}
              </Field>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
