import { describe, expect, it } from 'vitest'
import type { DoctorCheck } from '../src/shared/domain'
import { groupChecks, sectionsWithWork } from '../src/renderer/src/kit/setup'

const check = (id: string, status: DoctorCheck['status'] = 'ok'): DoctorCheck => ({ id, label: id, status, detail: '' }) as DoctorCheck

describe('the setup checks in the kit', () => {
  it('groups the checks in a fixed order and leaves out an empty group', () => {
    const sections = groupChecks([check('data-dir'), check('providers'), check('cli:claude'), check('github')])
    expect(sections.map((s) => s.id)).toEqual(['providers', 'integrations', 'computer'])
    expect(sections[0]?.checks.map((c) => c.id)).toEqual(['providers', 'cli:claude'])
    expect(groupChecks([check('providers')]).map((s) => s.id)).toEqual(['providers'])
  })

  it('opens the groups that still have something to do', () => {
    const sections = groupChecks([check('providers', 'fail'), check('github'), check('data-dir', 'warn')])
    expect(sectionsWithWork(sections)).toEqual(['providers', 'computer'])
  })
})
