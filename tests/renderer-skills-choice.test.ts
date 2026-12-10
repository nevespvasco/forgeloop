import { describe, expect, it } from 'vitest'
import type { Step } from '@shared/domain'
import { needsSkillsChoice } from '../src/renderer/src/lib/steps'

const step = (over: Partial<Step> & { id: string }): Step => ({ title: over.id, kind: 'generate', prompt: 'x', ...over }) as Step

describe('needsSkillsChoice', () => {
  it('is false without model steps', () => {
    expect(needsSkillsChoice({ steps: [] })).toBe(false)
    expect(needsSkillsChoice({ steps: [step({ id: 'c', kind: 'command' })] })).toBe(false)
  })
  it('is true when skills were never decided', () => {
    expect(needsSkillsChoice({ steps: [step({ id: 'a' })] })).toBe(true)
  })
  it('is false once decided, even as none', () => {
    expect(needsSkillsChoice({ skills: [], steps: [step({ id: 'a' })] })).toBe(false)
    expect(needsSkillsChoice({ skills: ['x'], steps: [step({ id: 'a' })] })).toBe(false)
  })
  it('finds a model step inside a loop', () => {
    expect(needsSkillsChoice({ steps: [step({ id: 'l', kind: 'loop', steps: [step({ id: 'a' })] })] })).toBe(true)
  })
  it('is false when a step picks its own skills', () => {
    expect(needsSkillsChoice({ steps: [step({ id: 'a', skills: [] })] })).toBe(false)
  })
})
